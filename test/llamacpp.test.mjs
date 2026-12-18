import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { writeContextState } from '../src/context-plan.mjs'
import {
  fetchServerProps,
  hasThinking,
  llamaRequestFields,
  looksLikeTextToolCall,
  parseServerProps,
  parseTextToolCalls,
  serverRoot,
} from '../src/llamacpp.mjs'
import { runPreflight } from '../src/preflight.mjs'
import { runProbe } from '../src/probe.mjs'
import { getProfile, samplingFor } from '../src/profiles.mjs'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const PROPS = {
  default_generation_settings: { id: 0, n_ctx: 65536, params: {} },
  total_slots: 1,
  chat_template: '{% if tools %}<tool_call>{% endif %}{% if enable_thinking %}<think>{% endif %}',
  modalities: { vision: true },
  build_info: 'b9000-abcdef',
}

test('serverRoot strips /v1 and trailing slashes', () => {
  assert.equal(serverRoot('http://127.0.0.1:2918/v1/'), 'http://127.0.0.1:2918')
  assert.equal(serverRoot('http://127.0.0.1:2918'), 'http://127.0.0.1:2918')
})

test('parseServerProps reads n_ctx, slots, template features and vision', () => {
  const parsed = parseServerProps(PROPS, 'x')
  assert.equal(parsed.nCtx, 65536)
  assert.equal(parsed.totalSlots, 1)
  assert.equal(parsed.templateSupportsTools, true)
  assert.equal(parsed.templateSupportsThinking, true)
  assert.equal(parsed.vision, true)
  assert.equal(parseServerProps({ data: [] }), null)
  assert.equal(parseServerProps(null), null)
})

test('fetchServerProps tries the server root first and returns null when the endpoint is absent', async () => {
  const seen = []
  const found = await fetchServerProps({
    baseUrl: 'http://127.0.0.1:2918/v1',
    fetchImpl: async (url) => {
      seen.push(url)
      return url === 'http://127.0.0.1:2918/props' ? json(PROPS) : json({}, 404)
    },
  })
  assert.equal(found.nCtx, 65536)
  assert.equal(seen[0], 'http://127.0.0.1:2918/props')
  const missing = await fetchServerProps({ baseUrl: 'http://127.0.0.1:2918/v1', fetchImpl: async () => json({ error: 'nope' }, 404) })
  assert.equal(missing, null)
  const throws = await fetchServerProps({ baseUrl: 'http://127.0.0.1:2918/v1', fetchImpl: async () => { throw new Error('refused') } })
  assert.equal(throws, null)
})

test('profiles carry Qwen sampling: edge runs without thinking, larger tiers think', () => {
  const edge = samplingFor(getProfile('edge-32g-12g'))
  assert.equal(edge.thinking, false)
  assert.deepEqual(edge.params, { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 1 })
  const full = samplingFor(getProfile('full-64g-16g'))
  assert.equal(full.thinking, true)
  assert.equal(full.params.temperature, 0.6)
  assert.equal(full.params.top_p, 0.95)
  assert.equal(samplingFor(getProfile('full-64g-16g'), 'off').params.top_p, 0.8)
  assert.throws(() => samplingFor(getProfile('edge-32g-12g'), 'maybe'), /thinking must be/)
  const fields = llamaRequestFields(getProfile('edge-32g-12g'))
  assert.deepEqual(fields.chat_template_kwargs, { enable_thinking: false })
  assert.equal(fields.min_p, 0)
})

test('thinking and text tool-call detection', () => {
  assert.equal(hasThinking({ reasoning_content: 'hmm' }), true)
  assert.equal(hasThinking({ content: '<think>x</think>51' }), true)
  assert.equal(hasThinking({ content: '51' }), false)
  assert.equal(looksLikeTextToolCall('<tool_call>{"name":"a","arguments":{}}</tool_call>'), true)
  assert.equal(looksLikeTextToolCall('{"name": "a", "arguments": {}}'), true)
  assert.equal(looksLikeTextToolCall('I will now run the check.'), false)
})

test('parseTextToolCalls recovers only allowed tool names', () => {
  const text = 'Running it.\n<tool_call>\n{"name": "shell", "arguments": {"command": "mpstudio check ."}}\n</tool_call>'
  const { calls, rest } = parseTextToolCalls(text, new Set(['shell']))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'shell')
  assert.deepEqual(JSON.parse(calls[0].arguments), { command: 'mpstudio check .' })
  assert.equal(rest, 'Running it.')
  const blocked = parseTextToolCalls(text, new Set(['read']))
  assert.equal(blocked.calls.length, 0)
  assert.equal(blocked.rest, text.trim())
  const bare = parseTextToolCalls('{"name":"read","arguments":{"path":"a"}}', ['read'])
  assert.equal(bare.calls.length, 1)
  assert.equal(bare.rest, '')
  assert.equal(parseTextToolCalls('{"name":"read"', ['read']).calls.length, 0)
})

const hardware = { platform: 'win32', ramGB: 32, vramGB: 12, gpuName: 'RTX' }
const asusDevice = { platform: 'win32', vendor: 'ASUSTeK COMPUTER INC.', model: 'ROG', isAsus: true }
const toolchain = {
  node: { version: '26.0.0', ok: true },
  mpstudio: { installed: true, version: '0.1.2', command: 'mpstudio', error: null },
  chrome: { found: true, path: '/chrome' },
  godot: { found: false, version: null },
  ffmpeg: { found: false, version: null },
}

function armorWithProps(props) {
  return async (url) => {
    if (url.endsWith('/v1/models')) return json({ data: [{ id: 'qwen3.6-35b-a3b' }] })
    if (url.endsWith('/props') && props) return json(props)
    return json({ error: 'not found' }, 404)
  }
}

test('preflight reports the server context and tells the agent to use it instead of asking', async () => {
  const report = await runPreflight({ baseUrl: 'http://127.0.0.1:2918/v1', hardware, toolchain, device: asusDevice, fetchImpl: armorWithProps(PROPS) })
  assert.equal(report.context.detectedContextTokens, 65536)
  assert.equal(report.api.server.nCtx, 65536)
  assert.ok(report.next.some((line) => /context set --detected/.test(line)))
  assert.equal(report.next.some((line) => /context 大小/.test(line)), false)
  assert.equal(report.profile.thinking, 'off')
})

test('preflight falls back to asking when /props is missing, and warns about a too-large recorded context and slots', async () => {
  const plain = await runPreflight({ baseUrl: 'http://127.0.0.1:2918/v1', hardware, toolchain, device: asusDevice, fetchImpl: armorWithProps(null) })
  assert.equal(plain.context.detectedContextTokens, null)
  assert.ok(plain.next.some((line) => /context 大小/.test(line)))

  const dir = mkdtempSync(join(tmpdir(), 'rog-llama-'))
  try {
    writeContextState(dir, { contextTokens: 131072, profile: 'edge-32g-12g' })
    const report = await runPreflight({
      baseUrl: 'http://127.0.0.1:2918/v1', hardware, toolchain, device: asusDevice, projectDir: dir,
      fetchImpl: armorWithProps({ ...PROPS, default_generation_settings: { n_ctx: 32768 }, total_slots: 4 }),
    })
    assert.ok(report.next.some((line) => /larger than what the server loaded/.test(line)))
    assert.ok(report.next.some((line) => /4 parallel slots/.test(line)))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}))
  })
}

async function withServer(handler, fn) {
  const requests = []
  const server = createServer(async (req, res) => {
    const body = await readBody(req)
    requests.push(body)
    const reply = (payload) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'one' } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [], usage: { completion_tokens: 1 } })}\n\n`)
      res.end('data: [DONE]\n\n')
      return
    }
    reply(handler(body, requests))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    return await fn(`http://127.0.0.1:${server.address().port}/v1`, requests)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

function llamaLike({ textToolCalls = false, controllable = true } = {}) {
  let cacheCalls = 0
  return (body) => {
    const last = body.messages[body.messages.length - 1]
    const msg = (message, extra = {}) => ({ choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 2 }, ...extra })
    if (last.role === 'tool') return msg({ role: 'assistant', content: 'MP-4417' })
    if (body.tools) {
      if (textToolCalls) return msg({ role: 'assistant', content: '<tool_call>{"name":"motionpad_probe","arguments":{"value":7}}</tool_call>' })
      return msg({ role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'motionpad_probe', arguments: '{"value":7}' } }] })
    }
    if (body.cache_prompt) {
      cacheCalls++
      const timings = cacheCalls === 1
        ? { prompt_n: 4100, cache_n: 0, prompt_per_second: 812.5, predicted_n: 1 }
        : { prompt_n: 6, cache_n: 4094, prompt_per_second: 300, predicted_n: 1 }
      return msg({ role: 'assistant', content: 'ok' }, { timings })
    }
    if (typeof last.content === 'string' && last.content.includes('17 times 3')) {
      const off = body.chat_template_kwargs?.enable_thinking === false
      return msg({ role: 'assistant', content: '51', ...(off && controllable ? {} : { reasoning_content: '17*3=51' }) })
    }
    if (Array.isArray(last.content)) return msg({ role: 'assistant', content: 'red' })
    return msg({ role: 'assistant', content: 'ok' })
  }
}

test('probe measures prompt processing, prefix cache reuse, tool loop, reliability and thinking control', async () => {
  await withServer(llamaLike(), async (baseUrl, requests) => {
    const report = await runProbe({ baseUrl, model: 'qwen', hardware: { ramGB: 32, vramGB: 12 }, toolTrials: 2 })
    assert.equal(report.ready, true)
    assert.equal(report.capabilities.toolLoop, true)
    assert.equal(report.checks.toolReliability.passed, 2)
    assert.equal(report.measured.promptTokensPerSecond, 812.5)
    assert.equal(report.measured.prefixCacheReuse, true)
    assert.equal(report.capabilities.thinkingControllable, true)
    assert.equal(report.inference.thinking, 'off')
    // Edge profile: every probe request asks the template to skip thinking unless the thinking check overrides it.
    const toolRequest = requests.find((r) => r.tools)
    assert.deepEqual(toolRequest.chat_template_kwargs, { enable_thinking: false })
  })
})

test('probe flags text tool calls and uncontrollable thinking, and is not ready without structured calls', async () => {
  await withServer(llamaLike({ textToolCalls: true, controllable: false }), async (baseUrl) => {
    const report = await runProbe({ baseUrl, model: 'qwen', hardware: { ramGB: 32, vramGB: 12 }, toolTrials: 2, cachePrefixTokens: 0 })
    assert.equal(report.ready, false)
    assert.equal(report.checks.toolReliability.textToolCalls, 2)
    assert.equal(report.checks.promptCache, null)
    assert.ok(report.warnings.some((w) => /as text instead of structured/.test(w)))
    assert.ok(report.warnings.some((w) => /could not be turned off/.test(w)))
  })
})
