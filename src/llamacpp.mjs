// Helpers for llama.cpp-based servers such as Armor EdgeAI. Every call is best-effort: a server that is not
// llama.cpp, or hides these endpoints, yields null instead of an error.
import { DEFAULT_API_KEY, DEFAULT_BASE_URL } from './constants.mjs'
import { samplingFor } from './profiles.mjs'

function trimSlash(value) {
  return String(value || DEFAULT_BASE_URL).replace(/\/+$/, '')
}

/** The server root: the OpenAI base URL without its trailing /v1. */
export function serverRoot(baseUrl) {
  return trimSlash(baseUrl).replace(/\/v1$/, '')
}

function toInt(value) {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : null
}

/** Reduce a llama-server GET /props body to the fields the preset uses. */
export function parseServerProps(body, source = null) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const nCtx = toInt(body.default_generation_settings?.n_ctx) ?? toInt(body.n_ctx)
  const totalSlots = toInt(body.total_slots)
  if (nCtx === null && totalSlots === null && typeof body.chat_template !== 'string') return null
  const template = typeof body.chat_template === 'string' ? body.chat_template : ''
  const modalities = body.modalities
  const vision = Array.isArray(modalities)
    ? modalities.includes('vision') || modalities.includes('image')
    : modalities && typeof modalities === 'object'
      ? Boolean(modalities.vision)
      : null
  return {
    source,
    nCtx,
    totalSlots,
    templateSupportsTools: template ? /\btools\b|tool_call/.test(template) : null,
    templateSupportsThinking: template ? /enable_thinking|<think>/.test(template) : null,
    vision,
    buildInfo: typeof body.build_info === 'string' ? body.build_info : null,
  }
}

/** Ask a llama.cpp server for its loaded context. Returns null when the endpoint is absent or unreadable. */
export async function fetchServerProps({ baseUrl, apiKey = DEFAULT_API_KEY, timeoutMs = 3000, fetchImpl = fetch } = {}) {
  const base = trimSlash(baseUrl)
  const candidates = [...new Set([`${serverRoot(base)}/props`, `${base}/props`])]
  for (const url of candidates) {
    try {
      const response = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response?.ok) continue
      const parsed = parseServerProps(await response.json(), url)
      if (parsed) return parsed
    } catch {
      // Not llama.cpp, or the endpoint is disabled: try the next candidate.
    }
  }
  return null
}

/**
 * Extra chat-completions fields for llama.cpp: Qwen sampling and the thinking switch.
 * `chat_template_kwargs.enable_thinking` is read by Qwen chat templates; other templates ignore it.
 */
export function llamaRequestFields(profile, override = undefined) {
  const { thinking, params } = samplingFor(profile, override)
  return { ...params, chat_template_kwargs: { enable_thinking: thinking } }
}

/** True when a reply carries Qwen thinking, either parsed (reasoning_content) or raw (<think>). */
export function hasThinking(message) {
  if (!message || typeof message !== 'object') return false
  if (typeof message.reasoning_content === 'string' && message.reasoning_content.trim()) return true
  return typeof message.content === 'string' && /<think>/.test(message.content)
}

const TOOL_CALL_TAG = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g

/** True when text looks like a tool call the server failed to parse (Qwen XML tags or a bare JSON call). */
export function looksLikeTextToolCall(text) {
  if (typeof text !== 'string' || !text) return false
  return /<tool_call>/.test(text) || /^\s*\{\s*"name"\s*:\s*"[^"]+"\s*,\s*"arguments"\s*:/.test(text)
}

/**
 * Recover tool calls a model wrote as text. Only names in `allowedNames` are accepted, so ordinary prose
 * that happens to contain JSON is never turned into an action.
 * Returns { calls: [{ name, arguments }], rest } where `rest` is the text with the recovered calls removed.
 */
export function parseTextToolCalls(text, allowedNames) {
  const allowed = allowedNames instanceof Set ? allowedNames : new Set(allowedNames ?? [])
  if (typeof text !== 'string' || !text || allowed.size === 0) return { calls: [], rest: text ?? '' }
  const calls = []
  const take = (raw) => {
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      return false
    }
    if (!parsed || typeof parsed.name !== 'string' || !allowed.has(parsed.name)) return false
    const args = parsed.arguments ?? parsed.parameters ?? {}
    calls.push({ name: parsed.name, arguments: typeof args === 'string' ? args : JSON.stringify(args) })
    return true
  }
  let rest = text.replace(TOOL_CALL_TAG, (whole, inner) => (take(inner) ? '' : whole))
  if (calls.length === 0) {
    const trimmed = rest.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}') && take(trimmed)) rest = ''
  }
  return { calls, rest: rest.trim() }
}
