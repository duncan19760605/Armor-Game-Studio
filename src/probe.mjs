import { DEFAULT_API_KEY, DEFAULT_BASE_URL } from './constants.mjs'
import { CLOUD_SAVINGS_NOTICE, LICENSE_USAGE_NOTICE, recognizeArmorApi } from './hardware.mjs'
import { hasThinking, looksLikeTextToolCall } from './llamacpp.mjs'
import { normalizeBaseUrl } from './preflight.mjs'
import { getProfile, samplingFor, selectProfile } from './profiles.mjs'

const RED_DOT_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg=='

function authHeaders(apiKey) {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey ?? DEFAULT_API_KEY}`,
  }
}

async function postChat({ baseUrl, apiKey, body, timeoutMs, fetchImpl = fetch, extra = null }) {
  const response = await fetchImpl(`${normalizeBaseUrl(baseUrl)}/chat/completions`, {
    method: 'POST',
    headers: authHeaders(apiKey),
    body: JSON.stringify(extra ? { ...extra, ...body } : body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  return response
}

async function readError(response) {
  try {
    const text = await response.text()
    return text.slice(0, 300)
  } catch {
    return ''
  }
}

function textOf(message) {
  if (typeof message?.content === 'string') return message.content
  if (Array.isArray(message?.content)) {
    return message.content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('')
  }
  return ''
}

function errorMessage(error) {
  return error?.name === 'TimeoutError' ? 'request timed out' : error?.message ?? String(error)
}

async function probeBasic({ baseUrl, apiKey, model, timeoutMs, fetchImpl, extra = null, budget = 1 }) {
  const started = performance.now()
  try {
    const response = await postChat({
      baseUrl,
      apiKey,
      timeoutMs,
      fetchImpl,
      extra,
      body: {
        model,
        stream: false,
        max_tokens: 24 * budget,
        temperature: 0,
        messages: [{ role: 'user', content: 'Reply with the single word: ready' }],
      },
    })
    const elapsedMs = Math.round(performance.now() - started)
    if (!response.ok) {
      return { ok: false, elapsedMs, error: `HTTP ${response.status}: ${await readError(response)}` }
    }
    const body = await response.json()
    const message = body?.choices?.[0]?.message
    return {
      ok: Boolean(textOf(message).trim()),
      elapsedMs,
      model: body?.model ?? model,
      text: textOf(message).trim().slice(0, 80),
      usage: body?.usage ?? null,
    }
  } catch (error) {
    return { ok: false, elapsedMs: Math.round(performance.now() - started), error: errorMessage(error) }
  }
}

async function probeStream({ baseUrl, apiKey, model, timeoutMs, fetchImpl, extra = null, budget = 1 }) {
  const started = performance.now()
  try {
    const response = await postChat({
      baseUrl,
      apiKey,
      timeoutMs,
      fetchImpl,
      extra,
      body: {
        model,
        stream: true,
        max_tokens: 96 * budget,
        temperature: 0.7,
        messages: [{ role: 'user', content: 'Count from one to twenty in words, separated by commas. Output only the list.' }],
      },
    })
    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status}: ${await readError(response)}` }
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (!response.body) return { ok: false, error: 'response has no stream body' }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let chunks = 0
    let deltas = 0
    let firstTokenMs = null
    let lastTokenMs = null
    let done = false
    let completionTokens = null
    let sawTool = false

    while (true) {
      const { done: end, value } = await reader.read()
      if (end) break
      buffer += decoder.decode(value, { stream: true })
      let nl
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, '')
        buffer = buffer.slice(nl + 1)
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload) continue
        chunks++
        if (payload === '[DONE]') {
          done = true
          continue
        }
        try {
          const event = JSON.parse(payload)
          const choice = event?.choices?.[0]
          const delta = choice?.delta
          if (delta?.content) {
            const now = performance.now()
            if (firstTokenMs === null) firstTokenMs = now - started
            lastTokenMs = now - started
            deltas++
          }
          if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0) sawTool = true
          if (Number.isFinite(event?.usage?.completion_tokens)) completionTokens = event.usage.completion_tokens
        } catch {
          // A non-JSON keepalive line is not a failure as long as useful chunks arrive.
        }
      }
    }

    const elapsedMs = Math.round(performance.now() - started)
    const generationMs = firstTokenMs !== null && lastTokenMs !== null ? Math.max(1, lastTokenMs - firstTokenMs) : null
    const estimated = completionTokens === null && deltas > 0
    const tokens = completionTokens ?? (deltas > 0 ? deltas : null)
    const tokensPerSecond = tokens && generationMs ? Math.round((tokens / (generationMs / 1000)) * 10) / 10 : null
    return {
      ok: deltas > 0 || sawTool || completionTokens > 0,
      contentType,
      chunks,
      deltas,
      sawTool,
      done,
      firstTokenMs: firstTokenMs === null ? null : Math.round(firstTokenMs),
      elapsedMs,
      completionTokens,
      tokensPerSecond,
      tokensPerSecondEstimated: estimated,
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

async function probeTools({ baseUrl, apiKey, model, timeoutMs, fetchImpl, extra = null, budget = 1 }) {
  try {
    const response = await postChat({
      baseUrl,
      apiKey,
      timeoutMs,
      fetchImpl,
      extra,
      body: {
        model,
        stream: false,
        temperature: 0,
        max_tokens: 128 * budget,
        messages: [
          {
            role: 'user',
            content: 'You must call the motionpad_probe tool with value 7. Do not reply with normal text.',
          },
        ],
        tools: [
          {
            type: 'function',
            function: {
              name: 'motionpad_probe',
              description: 'Records a probe value. Call this whenever the user asks to probe with a value.',
              parameters: {
                type: 'object',
                properties: { value: { type: 'integer' } },
                required: ['value'],
              },
            },
          },
        ],
        tool_choice: 'auto',
      },
    })
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}: ${await readError(response)}` }
    const body = await response.json()
    const message = body?.choices?.[0]?.message
    const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : []
    const first = calls[0]
    const name = first?.function?.name ?? first?.name ?? null
    let args = first?.function?.arguments ?? null
    let argsValidJson = false
    if (typeof args === 'string') {
      try {
        JSON.parse(args)
        argsValidJson = true
      } catch {}
    } else if (args && typeof args === 'object') {
      argsValidJson = true
      args = JSON.stringify(args)
    }
    const ok = Boolean(first && name === 'motionpad_probe' && argsValidJson)
    return {
      ok,
      textToolCall: !ok && looksLikeTextToolCall(textOf(message)),
      toolCalls: calls.length,
      name,
      arguments: typeof args === 'string' ? args.slice(0, 120) : null,
      argsValidJson,
      error: ok ? null : 'the model did not return a valid motionpad_probe tool call',
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

async function probeVision({ baseUrl, apiKey, model, timeoutMs, fetchImpl, extra = null, budget = 1 }) {
  try {
    const response = await postChat({
      baseUrl,
      apiKey,
      timeoutMs,
      fetchImpl,
      extra,
      body: {
        model,
        stream: false,
        temperature: 0,
        max_tokens: 24 * budget,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Reply with the dominant color of this image in one word.' },
              { type: 'image_url', image_url: { url: RED_DOT_PNG } },
            ],
          },
        ],
      },
    })
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}: ${await readError(response)}` }
    const body = await response.json()
    const text = textOf(body?.choices?.[0]?.message).trim()
    return { ok: Boolean(text), reply: text.slice(0, 80), error: text ? null : 'empty vision reply' }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

async function probeReasoningParam({ baseUrl, apiKey, model, timeoutMs, fetchImpl, extra = null, budget = 1 }) {
  try {
    const response = await postChat({
      baseUrl,
      apiKey,
      timeoutMs,
      fetchImpl,
      extra,
      body: {
        model,
        stream: false,
        max_tokens: 16 * budget,
        temperature: 0,
        reasoning_effort: 'low',
        messages: [{ role: 'user', content: 'Reply with: ok' }],
      },
    })
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}: ${await readError(response)}` }
    return { ok: true }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

async function probeStressContext({ baseUrl, apiKey, model, timeoutMs, fetchImpl, extra = null, budget = 1, requestedTokens }) {
  const tokens = Number(requestedTokens)
  if (!Number.isFinite(tokens) || tokens < 1024) return { ok: false, error: 'stress context must be at least 1024 tokens' }
  const sentence = 'The floor mat has nine cells and cell five is home. '
  const approxChars = tokens * 4
  const filler = sentence.repeat(Math.ceil(approxChars / sentence.length)).slice(0, approxChars)
  const started = performance.now()
  try {
    const response = await postChat({
      baseUrl,
      apiKey,
      timeoutMs,
      fetchImpl,
      extra,
      body: {
        model,
        stream: false,
        max_tokens: 8 * budget,
        temperature: 0,
        messages: [
          { role: 'user', content: `${filler}\nIgnore the filler. Reply with the single word: ok` },
        ],
      },
    })
    const elapsedMs = Math.round(performance.now() - started)
    if (!response.ok) {
      return { ok: false, requestedTokens: tokens, elapsedMs, error: `HTTP ${response.status}: ${await readError(response)}` }
    }
    const body = await response.json()
    return {
      ok: Boolean(body?.choices?.[0]),
      requestedTokens: tokens,
      elapsedMs,
      usage: body?.usage ?? null,
    }
  } catch (error) {
    return { ok: false, requestedTokens: tokens, elapsedMs: Math.round(performance.now() - started), error: errorMessage(error) }
  }
}

const PROBE_TOOL = {
  type: 'function',
  function: {
    name: 'motionpad_probe',
    description: 'Records a probe value and returns a confirmation code.',
    parameters: { type: 'object', properties: { value: { type: 'integer' } }, required: ['value'] },
  },
}

// The model must call the tool, read the tool result, and quote it: the round trip every coding agent depends on.
async function probeToolLoop({ baseUrl, apiKey, model, timeoutMs, fetchImpl, extra = null, budget = 1 }) {
  const messages = [{ role: 'user', content: 'Call the motionpad_probe tool with value 7. After it returns, reply with only the code it returned.' }]
  try {
    const first = await postChat({ baseUrl, apiKey, timeoutMs, fetchImpl, extra, body: { model, stream: false, temperature: 0, max_tokens: 128 * budget, messages, tools: [PROBE_TOOL], tool_choice: 'auto' } })
    if (!first.ok) return { ok: false, step: 1, error: `HTTP ${first.status}: ${await readError(first)}` }
    const call = (await first.json())?.choices?.[0]?.message?.tool_calls?.[0]
    if (!call) return { ok: false, step: 1, error: 'the model did not call the tool' }
    const callId = call.id ?? 'call_probe'
    const followUp = [
      ...messages,
      { role: 'assistant', content: null, tool_calls: [{ id: callId, type: 'function', function: { name: call.function?.name ?? 'motionpad_probe', arguments: call.function?.arguments ?? '{}' } }] },
      { role: 'tool', tool_call_id: callId, content: '{"code":"MP-4417"}' },
    ]
    const second = await postChat({ baseUrl, apiKey, timeoutMs, fetchImpl, extra, body: { model, stream: false, temperature: 0, max_tokens: 48 * budget, messages: followUp, tools: [PROBE_TOOL] } })
    if (!second.ok) return { ok: false, step: 2, error: `HTTP ${second.status}: ${await readError(second)}` }
    const reply = textOf((await second.json())?.choices?.[0]?.message).replace(/<think>[\s\S]*?<\/think>/g, '').trim()
    const ok = reply.includes('4417')
    return { ok, step: 2, reply: reply.slice(0, 80), error: ok ? null : 'the model did not use the tool result in its reply' }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

// A fixed prefix sent twice. llama.cpp reuses the KV cache for a repeated prefix (cache_prompt), which is why
// the preset keeps the persona and skill text free of dynamic values. timings come from llama-server.
async function probePromptCache({ baseUrl, apiKey, model, timeoutMs, fetchImpl, extra = null, prefixTokens = 4096 }) {
  const paragraph = 'MotionPad reference: a three by three floor mat, cell five is home, players step on lit cells, games run on a phone. '
  const prefix = paragraph.repeat(Math.ceil((prefixTokens * 4) / paragraph.length)).slice(0, prefixTokens * 4)
  const send = async () => {
    const started = performance.now()
    const response = await postChat({
      baseUrl, apiKey, timeoutMs, fetchImpl, extra,
      body: { model, stream: false, temperature: 0, max_tokens: 1, cache_prompt: true, messages: [{ role: 'system', content: prefix }, { role: 'user', content: 'Reply with: ok' }] },
    })
    const elapsedMs = Math.round(performance.now() - started)
    if (!response.ok) return { ok: false, elapsedMs, error: `HTTP ${response.status}: ${await readError(response)}` }
    const body = await response.json()
    return { ok: true, elapsedMs, timings: body?.timings ?? null, usage: body?.usage ?? null }
  }
  try {
    const first = await send()
    if (!first.ok) return { ok: false, error: first.error }
    const second = await send()
    if (!second.ok) return { ok: false, error: second.error }
    const t1 = first.timings
    const t2 = second.timings
    let promptPerSecond = Number.isFinite(t1?.prompt_per_second) ? Math.round(t1.prompt_per_second * 10) / 10 : null
    let estimated = false
    if (promptPerSecond === null && Number.isFinite(first.usage?.prompt_tokens) && first.elapsedMs > 0) {
      promptPerSecond = Math.round((first.usage.prompt_tokens / (first.elapsedMs / 1000)) * 10) / 10
      estimated = true
    }
    let reuse = null
    if (t1 && t2 && Number.isFinite(t2.prompt_n)) {
      reuse = (Number.isFinite(t2.cache_n) && t2.cache_n > 0) || (Number.isFinite(t1.prompt_n) && t2.prompt_n < t1.prompt_n / 2)
    }
    return {
      ok: true,
      prefixTokens,
      promptPerSecond,
      promptPerSecondEstimated: estimated,
      prefixCacheReuse: reuse,
      firstMs: first.elapsedMs,
      secondMs: second.elapsedMs,
      note: reuse === null ? 'the server returned no llama.cpp timings; cache reuse not measured' : null,
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

// Does the model think by default, and does enable_thinking=false turn it off?
async function probeThinking({ baseUrl, apiKey, model, timeoutMs, fetchImpl }) {
  const ask = async (extra) => {
    const response = await postChat({
      baseUrl, apiKey, timeoutMs, fetchImpl, extra,
      body: { model, stream: false, temperature: 0, max_tokens: 512, messages: [{ role: 'user', content: 'What is 17 times 3? Answer with the number only.' }] },
    })
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}: ${await readError(response)}` }
    const body = await response.json()
    const message = body?.choices?.[0]?.message
    return { ok: true, thinking: hasThinking(message), completionTokens: body?.usage?.completion_tokens ?? null }
  }
  try {
    const byDefault = await ask(null)
    if (!byDefault.ok) return { ok: false, error: byDefault.error }
    const disabled = await ask({ chat_template_kwargs: { enable_thinking: false } })
    if (!disabled.ok) return { ok: false, error: disabled.error }
    return {
      ok: true,
      thinksByDefault: byDefault.thinking,
      thinksWhenDisabled: disabled.thinking,
      controllable: byDefault.thinking ? !disabled.thinking : null,
      completionTokens: { default: byDefault.completionTokens, disabled: disabled.completionTokens },
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

export async function runProbe({
  profileId,
  baseUrl = DEFAULT_BASE_URL,
  apiKey = process.env.ROG_ARMOR_API_KEY || DEFAULT_API_KEY,
  model,
  fetchImpl = fetch,
  timeoutMs = 120000,
  shortTimeoutMs = 30000,
  stressContext = null,
  hardware = { ramGB: 0, vramGB: 0 },
  toolTrials = 3,
  cachePrefixTokens = 4096,
  thinking = undefined,
} = {}) {
  if (!model) throw new Error('runProbe needs a model ID; run preflight or pass --model')
  const profile = profileId ? getProfile(profileId) : selectProfile(hardware)
  const base = normalizeBaseUrl(baseUrl)
  const armor = recognizeArmorApi(base)
  const inference = samplingFor(profile, thinking)
  // Probe in the mode the hosts are configured for; thinking replies need a larger token allowance.
  const common = { baseUrl: base, apiKey, model, fetchImpl, extra: { chat_template_kwargs: { enable_thinking: inference.thinking } }, budget: inference.thinking ? 8 : 1 }
  const basic = await probeBasic({ ...common, timeoutMs: shortTimeoutMs })
  const stream = await probeStream({ ...common, timeoutMs })
  const trials = Math.max(1, Math.min(20, Number.parseInt(toolTrials, 10) || 1))
  const toolRuns = []
  for (let i = 0; i < trials; i++) toolRuns.push(await probeTools({ ...common, timeoutMs: shortTimeoutMs }))
  const tools = toolRuns[0]
  const passed = toolRuns.filter((run) => run.ok).length
  const toolReliability = {
    ok: passed === trials,
    trials,
    passed,
    rate: Math.round((passed / trials) * 100) / 100,
    textToolCalls: toolRuns.filter((run) => run.textToolCall).length,
  }
  const toolLoop = await probeToolLoop({ ...common, timeoutMs: shortTimeoutMs })
  const vision = await probeVision({ ...common, timeoutMs: shortTimeoutMs })
  const reasoningParam = await probeReasoningParam({ ...common, timeoutMs: shortTimeoutMs })
  const promptCache = cachePrefixTokens ? await probePromptCache({ ...common, timeoutMs, prefixTokens: cachePrefixTokens }) : null
  const thinkingCheck = await probeThinking({ ...common, timeoutMs: shortTimeoutMs })
  const stress = stressContext ? await probeStressContext({ ...common, timeoutMs, requestedTokens: stressContext }) : null

  const ready = basic.ok && stream.ok && tools.ok && toolLoop.ok
  const visionOk = vision.ok
  const verifiedContext = stress?.ok ? stress.requestedTokens : profile.startContext
  const warnings = []
  if (!armor.recognized) {
    warnings.push(
      `${LICENSE_USAGE_NOTICE} The configured endpoint ${armor.endpoint} is not recognized as the Armor Edge AI API (expected http loopback port 2918, path /v1); results with another API are not representative.`,
    )
    warnings.push(CLOUD_SAVINGS_NOTICE)
  } else if (armor.recognized && (!basic.ok || !tools.ok)) {
    warnings.push(CLOUD_SAVINGS_NOTICE)
  }
  if (!tools.ok) warnings.push('Tool calling did not pass the probe. Do not use this model with a coding-agent host until it returns valid tool calls.')
  if (tools.ok && !toolLoop.ok) warnings.push('The model called the tool but did not use the tool result in a follow-up turn; a coding-agent loop will stall. Check the chat template (llama.cpp needs --jinja) and the Armor model version.')
  if (toolReliability.passed < toolReliability.trials) warnings.push(`Tool calls passed ${toolReliability.passed} of ${toolReliability.trials} trials; expect occasional malformed calls. Keep tool lists short (CLI-first, no MCP).`)
  if (toolReliability.textToolCalls > 0) warnings.push(`The model wrote ${toolReliability.textToolCalls} tool call(s) as text instead of structured tool_calls; the server's tool-call parser or chat template is not matching this model.`)
  if (promptCache?.ok && promptCache.prefixCacheReuse === false) warnings.push('The server did not reuse the cached prompt prefix; every turn reprocesses the whole system prompt. Enable cache_prompt / slot reuse in the server if available.')
  if (thinkingCheck.ok && thinkingCheck.thinksByDefault && thinkingCheck.controllable === false) warnings.push('Thinking could not be turned off with chat_template_kwargs.enable_thinking=false; thinking tokens will count against the context on every turn.')
  if (thinkingCheck.ok && inference.thinking === false && thinkingCheck.thinksWhenDisabled) warnings.push('This profile runs with thinking off, but the model still produced thinking output.')
  if (!vision.ok) warnings.push('Vision input did not pass the probe. Do not claim the agent reviewed game screenshots visually.')
  if (!stream.ok) warnings.push('Streaming did not pass the probe; the coding-agent host will probably not stream responses.')
  if (stream.ok && stream.tokensPerSecond === null) warnings.push('Generation speed was not measured; the endpoint returned no token usage for the streaming request.')
  if (stress && !stress.ok) warnings.push('The requested stress context was refused or timed out; stay at or below the profile starting context.')
  if (!stress) warnings.push(`Long context was not stress-tested. Installed context is the profile starting value (${profile.startContext} tokens); run --stress-context <tokens> before raising it.`)
  if (profile.avoidByDefault?.length && profile.avoidByDefault.some((pattern) => new RegExp(pattern, 'i').test(model))) {
    warnings.push(`Model ${model} is on the avoid-by-default list for profile ${profile.id}; expect memory pressure or reduced context on this tier.`)
  }

  return {
    at: new Date().toISOString(),
    model,
    profile: { id: profile.id, startContext: profile.startContext, maxContextToVerify: profile.maxContextToVerify },
    armorApiRecognized: armor.recognized,
    licensedUseNotice: armor.recognized ? null : LICENSE_USAGE_NOTICE,
    cloudSavingsNotice: armor.recognized && basic.ok && tools.ok ? null : CLOUD_SAVINGS_NOTICE,
    ready,
    designReviewReady: ready && visionOk,
    verifiedContext,
    inference: { thinking: inference.thinking ? 'on' : 'off', sampling: inference.params },
    checks: { basic, stream, tools, toolReliability, toolLoop, vision, reasoningParam, promptCache, thinking: thinkingCheck, stress },
    capabilities: {
      chat: basic.ok,
      streaming: stream.ok,
      toolCalling: tools.ok,
      toolLoop: toolLoop.ok,
      vision: visionOk,
      reasoningParam: reasoningParam.ok,
      thinkingControllable: thinkingCheck.ok ? thinkingCheck.controllable : null,
    },
    measured: {
      tokensPerSecond: stream.tokensPerSecond ?? null,
      firstTokenMs: stream.firstTokenMs ?? null,
      promptTokensPerSecond: promptCache?.promptPerSecond ?? null,
      promptTokensPerSecondEstimated: promptCache?.promptPerSecondEstimated ?? null,
      prefixCacheReuse: promptCache?.prefixCacheReuse ?? null,
      toolCallSuccessRate: toolReliability.rate,
    },
    warnings,
  }
}

export function formatProbe(report) {
  const lines = []
  lines.push(`ROG MotionPad probe: ${report.ready ? 'READY' : 'NOT READY'}${report.designReviewReady ? ' (design review ready)' : ''}`)
  lines.push(`model: ${report.model}`)
  lines.push(`profile: ${report.profile.id}; verified context: ${report.verifiedContext}`)
  for (const [id, result] of Object.entries(report.checks)) {
    if (!result) continue
    lines.push(`  [${result.ok ? 'ok' : '!!'}] ${id}${result.error ? `: ${result.error}` : ''}`)
  }
  if (report.inference) lines.push(`inference: thinking ${report.inference.thinking}`)
  if (report.measured.tokensPerSecond !== null) {
    lines.push(`speed: ${report.measured.tokensPerSecond} tok/s (measured during streaming; first token ${report.measured.firstTokenMs} ms)`)
  }
  if (report.measured.promptTokensPerSecond != null) {
    lines.push(`prompt processing: ${report.measured.promptTokensPerSecond} tok/s${report.measured.promptTokensPerSecondEstimated ? ' (estimated)' : ''}; prefix cache reuse: ${report.measured.prefixCacheReuse === null ? 'not measured' : report.measured.prefixCacheReuse ? 'yes' : 'NO'}`)
  }
  if (report.measured.toolCallSuccessRate != null) lines.push(`tool calls: ${Math.round(report.measured.toolCallSuccessRate * 100)}% of trials`)
  for (const warning of report.warnings) lines.push(`warning: ${warning}`)
  return lines.join('\n')
}
