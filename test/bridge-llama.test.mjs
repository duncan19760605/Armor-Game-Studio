import assert from 'node:assert/strict'
import test from 'node:test'
import { ResponseStreamTranslator, fromChatResponse, stripThinking, toChatRequest } from '../src/bridge.mjs'
import { llamaRequestFields } from '../src/llamacpp.mjs'
import { getProfile } from '../src/profiles.mjs'

const shellTool = { type: 'function', name: 'shell', description: 'run', parameters: { type: 'object', properties: { cmd: { type: 'string' } } } }

test('bridge adds profile sampling and thinking defaults only where Codex left them unset', () => {
  const defaults = { ...llamaRequestFields(getProfile('edge-32g-12g')), parallel_tool_calls: false }
  const { chat, toolNames } = toChatRequest({ model: 'q', input: 'hi', temperature: 0.2, tools: [shellTool] }, { defaults })
  assert.equal(chat.temperature, 0.2)
  assert.equal(chat.top_k, 20)
  assert.equal(chat.min_p, 0)
  assert.deepEqual(chat.chat_template_kwargs, { enable_thinking: false })
  assert.equal(chat.parallel_tool_calls, false)
  assert.ok(toolNames.has('shell'))
  const noTools = toChatRequest({ model: 'q', input: 'hi' }, { defaults }).chat
  assert.equal(noTools.parallel_tool_calls, undefined)
})

test('non-streaming: thinking is stripped and a text-written tool call becomes a function_call', () => {
  assert.equal(stripThinking('<think>plan</think>\nanswer'), 'answer')
  const response = fromChatResponse(
    { choices: [{ message: { role: 'assistant', content: '<think>x</think>Listing.\n<tool_call>{"name":"shell","arguments":{"cmd":"dir"}}</tool_call>', reasoning_content: 'ignored' } }] },
    { toolNames: new Set(['shell']), model: 'q' },
  )
  assert.equal(response.output[0].type, 'message')
  assert.equal(response.output[0].content[0].text, 'Listing.')
  assert.equal(response.output[1].type, 'function_call')
  assert.equal(response.output[1].name, 'shell')
  assert.deepEqual(JSON.parse(response.output[1].arguments), { cmd: 'dir' })
  const unknown = fromChatResponse({ choices: [{ message: { content: '<tool_call>{"name":"rm","arguments":{}}</tool_call>' } }] }, { toolNames: new Set(['shell']) })
  assert.equal(unknown.output.length, 1)
  assert.equal(unknown.output[0].type, 'message')
})

function runStream(chunks, toolNames = new Set(['shell'])) {
  const events = []
  const translator = new ResponseStreamTranslator({ model: 'q', toolNames, send: (type, data) => events.push({ type, data }) })
  for (const chunk of chunks) translator.onDelta({ content: chunk })
  translator.finalize()
  return { events, output: events.at(-1).data.response.output }
}

test('streaming: split <think> blocks are dropped and the remaining text streams normally', () => {
  const { events, output } = runStream(['<thi', 'nk>planning', ' more</think>', 'Hello', ' world'])
  const text = events.filter((e) => e.type === 'response.output_text.delta').map((e) => e.data.delta).join('')
  assert.equal(text, 'Hello world')
  assert.equal(output.length, 1)
  assert.equal(output[0].content[0].text, 'Hello world')
})

test('streaming: a text-written tool call split across chunks is recovered as a function_call', () => {
  const { events, output } = runStream(['<tool_', 'call>{"name":"shell",', '"arguments":{"cmd":"dir"}}</tool_call>'])
  assert.equal(output.length, 1)
  assert.equal(output[0].type, 'function_call')
  assert.equal(output[0].name, 'shell')
  assert.ok(events.some((e) => e.type === 'response.function_call_arguments.delta'))
})

test('streaming: ordinary text and unknown tool names are passed through unchanged', () => {
  const plain = runStream(['<b>bold</b> text'])
  assert.equal(plain.output[0].content[0].text, '<b>bold</b> text')
  const blocked = runStream(['<tool_call>{"name":"rm","arguments":{}}</tool_call>'])
  assert.equal(blocked.output[0].type, 'message')
  const noTools = runStream(['<tool_call>x'], new Set())
  assert.equal(noTools.output[0].content[0].text, '<tool_call>x')
})
