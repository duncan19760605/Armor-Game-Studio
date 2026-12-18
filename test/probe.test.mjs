import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { formatProbe, runProbe } from '../src/probe.mjs'

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

async function withMockArmor(handler, fn) {
  const server = createServer(async (req, res) => {
    try {
      const body = await readJson(req)
      handler(body, req, res)
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: error.message }))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    return await fn(`http://127.0.0.1:${port}/v1`)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

function mockHandler({ toolCalls = true, vision = true, toolLoop = true } = {}) {
  return (body, req, res) => {
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunks = [
        { choices: [{ delta: { role: 'assistant', content: 'one, two, ' } }] },
        { choices: [{ delta: { content: 'three' }, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 15, completion_tokens: 4, total_tokens: 19 } },
      ]
      for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    const last = body.messages[body.messages.length - 1]
    let message = { role: 'assistant', content: 'ready' }
    if (last?.role === 'tool') {
      message = { role: 'assistant', content: toolLoop ? 'MP-4417' : 'Done.' }
    } else if (Array.isArray(body.tools) && body.tools.some((t) => t.function?.name === 'motionpad_probe')) {
      message = toolCalls
        ? {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'motionpad_probe', arguments: '{"value":7}' } }],
          }
        : { role: 'assistant', content: 'I cannot call tools.' }
    } else if (Array.isArray(last?.content)) {
      message = { role: 'assistant', content: vision ? 'red' : '' }
    } else if (body.reasoning_effort) {
      message = { role: 'assistant', content: 'ok' }
    } else if (typeof last?.content === 'string' && last.content.includes('Ignore the filler')) {
      message = { role: 'assistant', content: 'ok' }
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ model: body.model, choices: [{ message, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }))
  }
}

test('probe reports capabilities, speed, and verified stress context', async () => {
  await withMockArmor(mockHandler(), async (baseUrl) => {
    const report = await runProbe({ baseUrl, model: 'qwen-test', stressContext: 2048, hardware: { ramGB: 32, vramGB: 12 } })
    assert.equal(report.ready, true)
    assert.equal(report.designReviewReady, true)
    assert.equal(report.profile.id, 'edge-32g-12g')
    assert.equal(report.capabilities.toolCalling, true)
    assert.equal(report.capabilities.vision, true)
    assert.equal(report.capabilities.reasoningParam, true)
    assert.equal(report.verifiedContext, 2048)
    assert.notEqual(report.measured.tokensPerSecond, null)
    assert.equal(report.armorApiRecognized, false)
    assert.match(report.licensedUseNotice, /薩摩亞商傑尼斯, Samoa/)
    assert.match(report.licensedUseNotice, /currently only agrees to ASUS using this Game Agent for development/)
    assert.match(report.cloudSavingsNotice, /reduce token spend/)
    assert.ok(report.warnings.some((w) => /not recognized as the Armor Edge AI API/.test(w)))
    assert.ok(report.warnings.some((w) => /ASUS GPU laptops and desktops include Armor Edge AI/.test(w)))
    assert.match(formatProbe(report), /READY \(design review ready\)/)
  })
})

test('probe is not ready when tool calling fails, even if chat works', async () => {
  await withMockArmor(mockHandler({ toolCalls: false, vision: false }), async (baseUrl) => {
    const report = await runProbe({ baseUrl, model: 'qwen-test', hardware: { ramGB: 32, vramGB: 12 } })
    assert.equal(report.capabilities.chat, true)
    assert.equal(report.capabilities.toolCalling, false)
    assert.equal(report.ready, false)
    assert.equal(report.designReviewReady, false)
    assert.equal(report.verifiedContext, 32768)
    assert.ok(report.warnings.some((w) => /Tool calling/.test(w)))
    assert.ok(report.warnings.some((w) => /Vision input/.test(w)))
  })
})

test('probe records a user-declared Qwen4 warning on the edge profile', async () => {
  await withMockArmor(mockHandler(), async (baseUrl) => {
    const report = await runProbe({ baseUrl, model: 'qwen4-35b-a3b', profileId: 'edge-32g-12g' })
    assert.ok(report.warnings.some((w) => /avoid-by-default/.test(w)))
  })
})
