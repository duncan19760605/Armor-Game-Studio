import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { startBridge, toChatRequest } from '../src/bridge.mjs'

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function parseSse(text) {
  const events = []
  for (const block of text.split('\n\n')) {
    const lines = block.split('\n')
    const eventLine = lines.find((l) => l.startsWith('event:'))
    const dataLine = lines.find((l) => l.startsWith('data:'))
    if (!eventLine || !dataLine) continue
    events.push({ event: eventLine.slice(6).trim(), data: JSON.parse(dataLine.slice(5).trim()) })
  }
  return events
}

async function startMockUpstream() {
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'qwen-mock' }] }))
      return
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404)
      res.end()
      return
    }
    const body = JSON.parse(await readBody(req))
    const isCustom = body.tools?.some((t) => t.function?.name === 'apply_patch')
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (body.tools) {
        const name = isCustom ? 'apply_patch' : 'shell'
        const args = isCustom ? '{"input":"*** Begin Patch"}' : '{"cmd":"dir"}'
        const split = Math.max(1, Math.floor(args.length / 2))
        const chunks = [
          { choices: [{ delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_abc', type: 'function', function: { name, arguments: args.slice(0, split) } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(split) } }] }, finish_reason: 'tool_calls' }] },
          { choices: [], usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 } },
        ]
        for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      } else {
        const chunks = [
          { choices: [{ delta: { role: 'assistant', content: 'hello' } }] },
          { choices: [{ delta: { content: ' world' }, finish_reason: 'stop' }] },
          { choices: [], usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 } },
        ]
        for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      }
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        model: body.model,
        choices: [{ message: { role: 'assistant', content: 'hi there' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      }),
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}/v1` }
}

async function withBridge(fn) {
  const upstream = await startMockUpstream()
  const bridge = await startBridge({ port: 0, upstreamBaseUrl: upstream.baseUrl })
  try {
    await fn(bridge.url, bridge)
  } finally {
    await new Promise((resolve) => bridge.server.close(resolve))
    await new Promise((resolve) => upstream.server.close(resolve))
  }
}

test('toChatRequest maps instructions, messages, tool calls, outputs, and custom tools', () => {
  const { chat, customToolNames, warnings } = toChatRequest({
    model: 'qwen-mock',
    instructions: 'Be brief.',
    input: [
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'list files' }] },
      { type: 'function_call', call_id: 'call_1', name: 'shell', arguments: '{"cmd":"dir"}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'a.txt' },
      { type: 'custom_tool_call', call_id: 'call_2', name: 'apply_patch', input: 'patch' },
      { type: 'custom_tool_call_output', call_id: 'call_2', output: 'ok' },
    ],
    tools: [
      { type: 'function', name: 'shell', description: 'run', parameters: { type: 'object', properties: { cmd: { type: 'string' } } } },
      { type: 'custom', name: 'apply_patch', description: 'patch', format: { type: 'grammar' } },
      { type: 'web_search' },
    ],
    tool_choice: { type: 'function', name: 'shell' },
    parallel_tool_calls: false,
    max_output_tokens: 100,
    stream: true,
  })
  assert.equal(chat.messages[0].role, 'system')
  assert.equal(chat.messages[1].content, 'list files')
  assert.equal(chat.messages[2].role, 'assistant')
  assert.equal(chat.messages[2].tool_calls[0].function.name, 'shell')
  assert.equal(chat.messages[3].role, 'tool')
  assert.equal(chat.messages[3].tool_call_id, 'call_1')
  assert.deepEqual(JSON.parse(chat.messages[4].tool_calls[0].function.arguments), { input: 'patch' })
  assert.equal(chat.tools.length, 2)
  assert.equal(chat.tools[1].function.parameters.required[0], 'input')
  assert.deepEqual(chat.tool_choice, { type: 'function', function: { name: 'shell' } })
  assert.equal(chat.max_tokens, 100)
  assert.equal(chat.parallel_tool_calls, false)
  assert.equal(customToolNames.has('apply_patch'), true)
  assert.ok(warnings.some((w) => /web_search/.test(w)))
})

test('non-streaming responses are translated to a Responses object', async () => {
  await withBridge(async (url) => {
    const response = await fetch(`${url}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
      body: JSON.stringify({ model: 'qwen-mock', input: 'hello', stream: false }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.object, 'response')
    assert.equal(body.status, 'completed')
    assert.equal(body.output[0].type, 'message')
    assert.equal(body.output[0].content[0].text, 'hi there')
    assert.equal(body.usage.input_tokens, 5)
    assert.equal(body.usage.output_tokens, 2)
  })
})

test('streaming text is translated with Responses SSE events and usage', async () => {
  await withBridge(async (url) => {
    const response = await fetch(`${url}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
      body: JSON.stringify({ model: 'qwen-mock', input: 'hello', stream: true }),
    })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /text\/event-stream/)
    const events = parseSse(await response.text())
    const types = events.map((e) => e.event)
    assert.equal(types[0], 'response.created')
    assert.ok(types.includes('response.output_text.delta'))
    assert.equal(types.at(-1), 'response.completed')
    const deltas = events.filter((e) => e.event === 'response.output_text.delta').map((e) => e.data.delta).join('')
    assert.equal(deltas, 'hello world')
    const completed = events.at(-1).data.response
    assert.equal(completed.status, 'completed')
    assert.equal(completed.output[0].content[0].text, 'hello world')
    assert.equal(completed.usage.output_tokens, 2)
    assert.deepEqual(events.map((e) => e.data.sequence_number), events.map((_, i) => i))
  })
})

test('streaming function tool calls produce function_call output and argument deltas', async () => {
  await withBridge(async (url) => {
    const response = await fetch(`${url}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
      body: JSON.stringify({
        model: 'qwen-mock',
        input: 'list files',
        stream: true,
        tools: [{ type: 'function', name: 'shell', description: 'run', parameters: { type: 'object', properties: { cmd: { type: 'string' } } } }],
      }),
    })
    const events = parseSse(await response.text())
    const argDeltas = events.filter((e) => e.event === 'response.function_call_arguments.delta').map((e) => e.data.delta).join('')
    assert.equal(argDeltas, '{"cmd":"dir"}')
    const completed = events.at(-1).data.response
    assert.equal(completed.output[0].type, 'function_call')
    assert.equal(completed.output[0].name, 'shell')
    assert.equal(completed.output[0].arguments, '{"cmd":"dir"}')
    assert.equal(completed.output[0].call_id, 'call_abc')
  })
})

test('streaming custom tool calls are unwrapped to custom_tool_call input', async () => {
  await withBridge(async (url) => {
    const response = await fetch(`${url}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
      body: JSON.stringify({
        model: 'qwen-mock',
        input: 'patch it',
        stream: true,
        tools: [{ type: 'custom', name: 'apply_patch', description: 'patch', format: { type: 'grammar' } }],
      }),
    })
    const events = parseSse(await response.text())
    const completed = events.at(-1).data.response
    assert.equal(completed.output[0].type, 'custom_tool_call')
    assert.equal(completed.output[0].input, '*** Begin Patch')
    assert.ok(events.some((e) => e.event === 'response.custom_tool_call_input.done'))
  })
})

test('bridge exposes health and proxies /models; unknown paths return 404 JSON', async () => {
  await withBridge(async (url) => {
    const health = await (await fetch(`${url.replace(/\/v1$/, '')}/health`)).json()
    assert.equal(health.ok, true)
    const models = await (await fetch(`${url}/models`)).json()
    assert.equal(models.data[0].id, 'qwen-mock')
    const missing = await fetch(`${url}/nope`)
    assert.equal(missing.status, 404)
    const body = await missing.json()
    assert.equal(body.error.type, 'not_found')
  })
})
