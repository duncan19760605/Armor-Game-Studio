import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { DEFAULT_API_KEY, DEFAULT_BASE_URL } from './constants.mjs'
import { parseTextToolCalls } from './llamacpp.mjs'
import { normalizeBaseUrl } from './preflight.mjs'

const MAX_BODY_BYTES = 64 * 1024 * 1024

function newId(prefix) {
  return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 24)}`
}

function normalizeImageUrl(value) {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && typeof value.url === 'string') return value.url
  return ''
}

function contentToChat(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : String(content)
  const parts = []
  for (const part of content) {
    if (typeof part === 'string') {
      parts.push({ type: 'text', text: part })
      continue
    }
    const type = part?.type
    if (type === 'input_text' || type === 'output_text' || type === 'text' || type === 'summary_text') {
      parts.push({ type: 'text', text: part.text ?? part.summary_text ?? '' })
    } else if (type === 'input_image') {
      parts.push({ type: 'image_url', image_url: { url: normalizeImageUrl(part.image_url) } })
    } else if (type === 'refusal') {
      parts.push({ type: 'text', text: part.refusal ?? '' })
    } else {
      parts.push({ type: 'text', text: JSON.stringify(part) })
    }
  }
  if (parts.every((part) => part.type === 'text')) return parts.map((part) => part.text).join('')
  return parts
}

function pushToolCall(messages, toolCall) {
  const last = messages[messages.length - 1]
  if (last && last.role === 'assistant' && Array.isArray(last.tool_calls)) {
    last.tool_calls.push(toolCall)
  } else {
    messages.push({ role: 'assistant', content: null, tool_calls: [toolCall] })
  }
}

function outputText(output) {
  if (typeof output === 'string') return output
  if (Array.isArray(output)) return contentToChat(output)
  return output == null ? '' : JSON.stringify(output)
}

/**
 * `defaults` are fields the bridge adds when Codex leaves them unset: the profile's Qwen sampling, the thinking
 * switch, and parallel_tool_calls=false (one local model, sequential tools).
 */
export function toChatRequest(body, { defaults = null } = {}) {
  const messages = []
  const customToolNames = new Set()
  const warnings = []

  if (body.instructions) messages.push({ role: 'system', content: String(body.instructions) })

  if (typeof body.input === 'string') {
    messages.push({ role: 'user', content: body.input })
  } else if (Array.isArray(body.input)) {
    for (const item of body.input) {
      if (typeof item === 'string') {
        messages.push({ role: 'user', content: item })
        continue
      }
      if (!item || typeof item !== 'object') continue
      if (item.type === 'function_call') {
        pushToolCall(messages, {
          id: item.call_id || item.id || newId('call'),
          type: 'function',
          function: { name: item.name, arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}) },
        })
      } else if (item.type === 'custom_tool_call') {
        pushToolCall(messages, {
          id: item.call_id || item.id || newId('call'),
          type: 'function',
          function: { name: item.name, arguments: JSON.stringify({ input: item.input ?? '' }) },
        })
      } else if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
        messages.push({ role: 'tool', tool_call_id: item.call_id || '', content: outputText(item.output) })
      } else if (item.type === 'message' || item.role) {
        const role = item.role === 'developer' ? 'system' : item.role || 'user'
        messages.push({ role, content: contentToChat(item.content) })
      } else if (item.type === 'reasoning') {
        // Reasoning items are not replayed into chat completions.
      } else {
        warnings.push(`ignored input item type ${String(item.type)}`)
      }
    }
  }

  const tools = []
  if (Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if (!tool || typeof tool !== 'object') continue
      if (tool.type === 'function') {
        const fn = tool.function && typeof tool.function === 'object' ? tool.function : tool
        if (!fn.name) continue
        tools.push({
          type: 'function',
          function: {
            name: fn.name,
            description: fn.description ?? '',
            parameters: fn.parameters ?? { type: 'object', properties: {} },
          },
        })
      } else if (tool.type === 'custom' && tool.name) {
        customToolNames.add(tool.name)
        tools.push({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description ?? '',
            parameters: {
              type: 'object',
              properties: { input: { type: 'string', description: 'Freeform input for the tool.' } },
              required: ['input'],
            },
          },
        })
      } else {
        warnings.push(`ignored tool type ${String(tool.type)}`)
      }
    }
  }

  const chat = { model: body.model, messages }
  if (tools.length > 0) {
    chat.tools = tools
    if (body.tool_choice !== undefined) {
      if (typeof body.tool_choice === 'string') chat.tool_choice = body.tool_choice
      else if (body.tool_choice?.type === 'function' || body.tool_choice?.type === 'custom') {
        chat.tool_choice = { type: 'function', function: { name: body.tool_choice.name } }
      }
    }
    if (typeof body.parallel_tool_calls === 'boolean') chat.parallel_tool_calls = body.parallel_tool_calls
  }
  if (Number.isFinite(body.max_output_tokens)) chat.max_tokens = body.max_output_tokens
  if (Number.isFinite(body.temperature)) chat.temperature = body.temperature
  if (Number.isFinite(body.top_p)) chat.top_p = body.top_p
  if (defaults && typeof defaults === 'object') {
    for (const [key, value] of Object.entries(defaults)) {
      if (key === 'parallel_tool_calls' && !chat.tools) continue
      if (chat[key] === undefined) chat[key] = value
    }
  }
  chat.stream = Boolean(body.stream)
  const toolNames = new Set(tools.map((tool) => tool.function.name))
  return { chat, customToolNames, toolNames, warnings }
}

function usageFromChat(usage) {
  return {
    input_tokens: usage?.prompt_tokens ?? 0,
    input_tokens_details: { cached_tokens: usage?.prompt_tokens_details?.cached_tokens ?? 0 },
    output_tokens: usage?.completion_tokens ?? 0,
    output_tokens_details: { reasoning_tokens: usage?.completion_tokens_details?.reasoning_tokens ?? 0 },
    total_tokens: usage?.total_tokens ?? (usage?.prompt_tokens ?? 0) + (usage?.completion_tokens ?? 0),
  }
}

function baseResponse({ id, model, output, usage, status = 'completed', error = null, createdAt }) {
  return {
    id,
    object: 'response',
    created_at: createdAt ?? Math.floor(Date.now() / 1000),
    status,
    background: false,
    error,
    incomplete_details: null,
    instructions: null,
    max_output_tokens: null,
    model,
    output,
    parallel_tool_calls: false,
    previous_response_id: null,
    reasoning: { effort: null, summary: null },
    store: false,
    temperature: 1,
    text: { format: { type: 'text' } },
    tool_choice: 'auto',
    tools: [],
    top_p: 1,
    truncation: 'disabled',
    usage: usage ?? usageFromChat(null),
    user: null,
    metadata: {},
  }
}

function messageItem(id, text, status = 'completed') {
  return {
    id,
    type: 'message',
    status,
    role: 'assistant',
    content: status === 'completed' ? [{ type: 'output_text', text, annotations: [] }] : [],
  }
}

function parseCustomInput(args) {
  if (typeof args !== 'string') return String(args?.input ?? '')
  try {
    const parsed = JSON.parse(args)
    if (parsed && typeof parsed === 'object' && typeof parsed.input === 'string') return parsed.input
  } catch {}
  return args
}

function toolItemFromChat(toolCall, customToolNames) {
  const name = toolCall?.function?.name ?? toolCall?.name ?? ''
  const callId = toolCall?.id || newId('call')
  const args = toolCall?.function?.arguments ?? ''
  const argsString = typeof args === 'string' ? args : JSON.stringify(args ?? {})
  if (customToolNames.has(name)) {
    return {
      id: newId('ctc'),
      type: 'custom_tool_call',
      status: 'completed',
      call_id: callId,
      name,
      input: parseCustomInput(argsString),
    }
  }
  return {
    id: newId('fc'),
    type: 'function_call',
    status: 'completed',
    call_id: callId,
    name,
    arguments: argsString,
  }
}

/** Remove Qwen thinking that a server left in the content (llama.cpp --reasoning-format none). */
export function stripThinking(text) {
  if (typeof text !== 'string') return text
  return text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^\s*<think>[\s\S]*$/, '').trim()
}

export function fromChatResponse(chat, { customToolNames = new Set(), toolNames = new Set(), model, id, createdAt } = {}) {
  const message = chat?.choices?.[0]?.message ?? {}
  const output = []
  // reasoning_content is not replayed: Codex cannot send it back to a chat-completions model.
  let text = stripThinking(typeof message.content === 'string' ? message.content : contentToChat(message.content))
  let calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
  if (calls.length === 0 && typeof text === 'string' && toolNames.size > 0) {
    const recovered = parseTextToolCalls(text, toolNames)
    if (recovered.calls.length > 0) {
      calls = recovered.calls.map((call) => ({ id: newId('call'), type: 'function', function: { name: call.name, arguments: call.arguments } }))
      text = recovered.rest
    }
  }
  if (typeof text === 'string' && text.length > 0) output.push(messageItem(newId('msg'), text))
  for (const call of calls) output.push(toolItemFromChat(call, customToolNames))
  return baseResponse({
    id: id ?? newId('resp'),
    model: model ?? chat?.model ?? 'unknown',
    output,
    usage: usageFromChat(chat?.usage),
    createdAt,
  })
}

/**
 * Translates streaming chat-completions chunks into Responses API SSE events.
 * `send(eventType, payload)` is supplied by the HTTP layer.
 */
export class ResponseStreamTranslator {
  constructor({ model, customToolNames = new Set(), toolNames = new Set(), send }) {
    this.model = model
    this.customToolNames = customToolNames
    this.toolNames = toolNames
    // Text is held back while it may still turn out to be <think> or a text-written <tool_call>.
    this.textMode = 'detect'
    this.pending = ''
    this.send = send
    this.responseId = newId('resp')
    this.createdAt = Math.floor(Date.now() / 1000)
    this.sequence = 0
    this.started = false
    this.finished = false
    this.openedCount = 0
    this.ordered = []
    this.message = null
    this.tools = new Map()
    this.usage = null
    this.finishReason = null
  }

  emit(type, payload) {
    this.send(type, { type, sequence_number: this.sequence++, ...payload })
  }

  start() {
    if (this.started) return
    this.started = true
    this.emit('response.created', {
      response: baseResponse({ id: this.responseId, model: this.model, output: [], status: 'in_progress', createdAt: this.createdAt, usage: null }),
    })
    this.emit('response.in_progress', {
      response: baseResponse({ id: this.responseId, model: this.model, output: [], status: 'in_progress', createdAt: this.createdAt, usage: null }),
    })
  }

  ensureMessage() {
    if (this.message) return this.message
    const outputIndex = this.openedCount++
    const state = { kind: 'message', outputIndex, id: newId('msg'), text: '', opened: true }
    this.message = state
    this.ordered.push(state)
    this.emit('response.output_item.added', {
      output_index: outputIndex,
      item: { id: state.id, type: 'message', status: 'in_progress', role: 'assistant', content: [] },
    })
    this.emit('response.content_part.added', {
      item_id: state.id,
      output_index: outputIndex,
      content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] },
    })
    return state
  }

  ensureTool(call) {
    const index = Number.isInteger(call.index) ? call.index : 0
    let state = this.tools.get(index)
    if (state) return state
    const name = call.function?.name ?? call.name ?? ''
    const custom = this.customToolNames.has(name)
    state = {
      kind: custom ? 'custom' : 'function',
      outputIndex: this.openedCount++,
      id: newId(custom ? 'ctc' : 'fc'),
      callId: call.id || newId('call'),
      name,
      arguments: '',
      opened: true,
    }
    this.tools.set(index, state)
    this.ordered.push(state)
    const item = custom
      ? { id: state.id, type: 'custom_tool_call', status: 'in_progress', call_id: state.callId, name: state.name, input: '' }
      : { id: state.id, type: 'function_call', status: 'in_progress', call_id: state.callId, name: state.name, arguments: '' }
    this.emit('response.output_item.added', { output_index: state.outputIndex, item })
    return state
  }

  emitText(text) {
    if (!text) return
    const state = this.ensureMessage()
    state.text += text
    this.emit('response.output_text.delta', {
      item_id: state.id,
      output_index: state.outputIndex,
      content_index: 0,
      delta: text,
    })
  }

  onText(chunk) {
    if (this.textMode === 'text') {
      this.emitText(chunk)
      return
    }
    this.pending += chunk
    while (true) {
      if (this.textMode === 'think') {
        const end = this.pending.indexOf('</think>')
        if (end === -1) return
        this.pending = this.pending.slice(end + '</think>'.length)
        this.textMode = 'detect'
        continue
      }
      if (this.textMode === 'toolcall') return
      const head = this.pending.trimStart()
      if (head === '') return
      if ('<think>'.startsWith(head) || (this.toolNames.size > 0 && '<tool_call>'.startsWith(head))) return
      if (head.startsWith('<think>')) {
        this.textMode = 'think'
        continue
      }
      if (this.toolNames.size > 0 && head.startsWith('<tool_call>')) {
        this.textMode = 'toolcall'
        return
      }
      this.textMode = 'text'
      const flush = this.pending
      this.pending = ''
      this.emitText(flush)
      return
    }
  }

  flushPending() {
    const pending = this.pending
    this.pending = ''
    const mode = this.textMode
    this.textMode = 'text'
    if (mode === 'think' || !pending.trim()) return
    if (mode === 'toolcall' && this.tools.size === 0) {
      const recovered = parseTextToolCalls(pending, this.toolNames)
      if (recovered.calls.length > 0) {
        this.emitText(recovered.rest)
        recovered.calls.forEach((call, i) => {
          const state = this.ensureTool({ index: 1000 + i, id: newId('call'), function: { name: call.name } })
          state.arguments = call.arguments
          if (state.kind === 'function') {
            this.emit('response.function_call_arguments.delta', { item_id: state.id, output_index: state.outputIndex, delta: call.arguments })
          }
        })
        return
      }
    }
    this.emitText(pending)
  }

  onDelta(delta) {
    this.start()
    if (!delta || typeof delta !== 'object') return
    if (typeof delta.content === 'string' && delta.content.length > 0) this.onText(delta.content)
    if (Array.isArray(delta.tool_calls)) {
      for (const call of delta.tool_calls) {
        if (!call || typeof call !== 'object') continue
        const state = this.ensureTool(call)
        const namePart = call.function?.name
        if (namePart && !state.name) state.name = namePart
        const argPart = call.function?.arguments
        if (typeof argPart === 'string' && argPart.length > 0) {
          state.arguments += argPart
          if (state.kind === 'function') {
            this.emit('response.function_call_arguments.delta', {
              item_id: state.id,
              output_index: state.outputIndex,
              delta: argPart,
            })
          }
        }
      }
    }
  }

  onUsage(usage) {
    if (usage) this.usage = usage
  }

  onFinishReason(reason) {
    if (reason) this.finishReason = reason
  }

  finalize() {
    if (this.finished) return
    this.start()
    this.flushPending()
    this.finished = true
    const ordered = (this.ordered ?? []).slice().sort((a, b) => a.outputIndex - b.outputIndex)
    const output = []
    for (const state of ordered) {
      if (state.kind === 'message') {
        const item = messageItem(state.id, state.text, 'completed')
        this.emit('response.output_text.done', {
          item_id: state.id,
          output_index: state.outputIndex,
          content_index: 0,
          text: state.text,
        })
        this.emit('response.content_part.done', {
          item_id: state.id,
          output_index: state.outputIndex,
          content_index: 0,
          part: { type: 'output_text', text: state.text, annotations: [] },
        })
        this.emit('response.output_item.done', { output_index: state.outputIndex, item })
        output.push(item)
      } else if (state.kind === 'function') {
        const item = {
          id: state.id,
          type: 'function_call',
          status: 'completed',
          call_id: state.callId,
          name: state.name,
          arguments: state.arguments,
        }
        this.emit('response.function_call_arguments.done', {
          item_id: state.id,
          output_index: state.outputIndex,
          arguments: state.arguments,
        })
        this.emit('response.output_item.done', { output_index: state.outputIndex, item })
        output.push(item)
      } else {
        const input = parseCustomInput(state.arguments)
        const item = {
          id: state.id,
          type: 'custom_tool_call',
          status: 'completed',
          call_id: state.callId,
          name: state.name,
          input,
        }
        this.emit('response.custom_tool_call_input.delta', {
          item_id: state.id,
          output_index: state.outputIndex,
          delta: input,
        })
        this.emit('response.custom_tool_call_input.done', {
          item_id: state.id,
          output_index: state.outputIndex,
          input,
        })
        this.emit('response.output_item.done', { output_index: state.outputIndex, item })
        output.push(item)
      }
    }
    const response = baseResponse({
      id: this.responseId,
      model: this.model,
      output,
      usage: usageFromChat(this.usage),
      createdAt: this.createdAt,
    })
    this.emit('response.completed', { response })
  }

  fail(message, code = 'bridge_error') {
    if (this.finished) return
    this.finished = true
    this.start()
    this.emit('response.failed', {
      response: baseResponse({
        id: this.responseId,
        model: this.model,
        output: [],
        status: 'failed',
        error: { code, message },
        createdAt: this.createdAt,
        usage: null,
      }),
    })
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
  res.end(body)
}

function errorPayload(message, type = 'bridge_error', status = 502) {
  return { error: { message, type, code: type }, status }
}

async function streamChatToResponses({ upstreamResponse, res, translator }) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  })
  const reader = upstreamResponse.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  translator.start()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let nl
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, '')
        buffer = buffer.slice(nl + 1)
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload) continue
        if (payload === '[DONE]') continue
        let chunk
        try {
          chunk = JSON.parse(payload)
        } catch {
          continue
        }
        if (chunk?.usage) translator.onUsage(chunk.usage)
        const choice = chunk?.choices?.[0]
        if (choice?.delta) translator.onDelta(choice.delta)
        if (choice?.finish_reason) translator.onFinishReason(choice.finish_reason)
      }
    }
    translator.finalize()
  } catch (error) {
    translator.fail(error.message)
  } finally {
    res.end()
  }
}

export function createBridgeServer({ upstreamBaseUrl = DEFAULT_BASE_URL, fetchImpl = fetch, defaultApiKey = process.env.ROG_ARMOR_API_KEY || DEFAULT_API_KEY, defaults = null } = {}) {
  const upstream = normalizeBaseUrl(upstreamBaseUrl)
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      const path = url.pathname.replace(/^\/v1(?=\/|$)/, '') || '/'
      if (req.method === 'GET' && path === '/health') {
        sendJson(res, 200, { ok: true, service: 'rog-mp-bridge', upstream })
        return
      }
      if (req.method === 'GET' && path === '/models') {
        const headers = { Authorization: req.headers.authorization || `Bearer ${defaultApiKey}` }
        const upstreamResponse = await fetchImpl(`${upstream}/models`, { headers, signal: AbortSignal.timeout(15000) })
        const text = await upstreamResponse.text()
        res.writeHead(upstreamResponse.status, { 'Content-Type': upstreamResponse.headers.get('content-type') || 'application/json' })
        res.end(text)
        return
      }
      if (req.method !== 'POST' || path !== '/responses') {
        sendJson(res, 404, errorPayload('not found; this bridge serves /v1/responses, /v1/models and /health', 'not_found', 404))
        return
      }
      const raw = await readBody(req)
      let body
      try {
        body = JSON.parse(raw)
      } catch {
        sendJson(res, 400, errorPayload('invalid JSON body', 'invalid_request_error', 400))
        return
      }
      const { chat, customToolNames, toolNames } = toChatRequest(body, { defaults })
      const model = body.model || chat.model || 'unknown'
      const headers = {
        'Content-Type': 'application/json',
        Authorization: req.headers.authorization || `Bearer ${defaultApiKey}`,
      }
      const upstreamResponse = await fetchImpl(`${upstream}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(chat),
        signal: AbortSignal.timeout(600000),
      })
      if (!upstreamResponse.ok) {
        const text = await upstreamResponse.text().catch(() => '')
        sendJson(res, upstreamResponse.status, errorPayload(text.slice(0, 2000) || `upstream HTTP ${upstreamResponse.status}`, 'upstream_error', upstreamResponse.status))
        return
      }
      if (chat.stream) {
        const translator = new ResponseStreamTranslator({
          model,
          customToolNames,
          toolNames,
          send: (type, payload) => {
            if (!res.writableEnded) res.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`)
          },
        })
        await streamChatToResponses({ upstreamResponse, res, translator })
      } else {
        const upstreamBody = await upstreamResponse.json()
        sendJson(res, 200, fromChatResponse(upstreamBody, { customToolNames, toolNames, model }))
      }
    } catch (error) {
      if (res.headersSent) {
        if (!res.writableEnded) res.end()
      } else {
        sendJson(res, 502, errorPayload(error.message || 'bridge request failed'))
      }
    }
  })
}

export function startBridge({ port = 2919, host = '127.0.0.1', upstreamBaseUrl = DEFAULT_BASE_URL, fetchImpl = fetch, defaults = null } = {}) {
  const server = createBridgeServer({ upstreamBaseUrl, fetchImpl, defaults })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      const address = server.address()
      resolve({ server, port: address.port, host, url: `http://${host}:${address.port}/v1`, upstream: normalizeBaseUrl(upstreamBaseUrl) })
    })
  })
}
