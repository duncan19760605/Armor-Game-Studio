import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { writeContextState } from '../src/context-plan.mjs'
import { runPreflight } from '../src/preflight.mjs'

const hardware = { platform: 'win32', ramGB: 32, vramGB: 12, gpuName: 'NVIDIA GeForce RTX 5080 Laptop GPU' }
const asusDevice = { platform: 'win32', vendor: 'ASUSTeK COMPUTER INC.', model: 'ROG Strix G16', isAsus: true }
const otherDevice = { platform: 'win32', vendor: 'Dell Inc.', model: 'XPS 15', isAsus: false }
const toolchain = {
  node: { version: '26.0.0', ok: true },
  mpstudio: { installed: true, version: '0.1.2', command: 'mpstudio.cmd', error: null },
  chrome: { found: true, path: 'C:/Chrome/chrome.exe' },
  godot: { found: false, version: null },
  ffmpeg: { found: true, version: 'ffmpeg 7' },
}

function mockFetch(ids, { fail = false } = {}) {
  return async (url) => {
    assert.match(url, /\/v1\/models$/)
    if (fail) throw new Error('connection refused')
    return new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
}

test('preflight is ready with a matching ASUS edge setup, selects Qwen 3.6, and reports optimized target', async () => {
  const report = await runPreflight({
    baseUrl: 'http://127.0.0.1:2918/v1/',
    apiKey: 'secret-that-must-not-leak',
    hardware,
    toolchain,
    device: asusDevice,
    fetchImpl: mockFetch(['qwen4-35b-a3b', 'qwen3.8-27b', 'qwen3.6-35b-a3b']),
  })
  assert.equal(report.ready, true)
  assert.equal(report.optimizedForAsus, true)
  assert.equal(report.compatibility.isAsus, true)
  assert.equal(report.compatibility.armorApiRecognized, true)
  assert.deepEqual(report.compatibility.notices, [])
  assert.equal(report.profile.id, 'edge-32g-12g')
  assert.equal(report.model, 'qwen3.6-35b-a3b')
  assert.equal(report.api.baseUrl, 'http://127.0.0.1:2918/v1')
  assert.equal(JSON.stringify(report).includes('secret-that-must-not-leak'), false)
  assert.equal(report.context.configured, false)
  assert.ok(report.next.some((line) => /context 大小/.test(line)))
})

test('explicit profile that the hardware cannot hold is not ready', async () => {
  const report = await runPreflight({
    profileId: 'full-64g-16g',
    hardware,
    toolchain,
    device: asusDevice,
    fetchImpl: mockFetch(['qwen4-35b-a3b']),
  })
  assert.equal(report.ready, false)
  assert.equal(report.checks.find((c) => c.id === 'hardware').ok, false)
})

test('missing Studio, Chrome, and unreachable Armor are reported with next steps', async () => {
  const report = await runPreflight({
    hardware,
    toolchain: {
      ...toolchain,
      mpstudio: { installed: false, version: null, command: null, error: 'not found' },
      chrome: { found: false, path: null },
    },
    device: asusDevice,
    fetchImpl: mockFetch([], { fail: true }),
  })
  assert.equal(report.ready, false)
  assert.equal(report.checks.find((c) => c.id === 'studio').ok, false)
  assert.equal(report.checks.find((c) => c.id === 'chrome').ok, false)
  assert.equal(report.checks.find((c) => c.id === 'armor').ok, false)
  assert.equal(report.checks.find((c) => c.id === 'model').ok, false)
  assert.ok(report.next.length >= 3)
  assert.equal(report.compatibility.cloudSavingsNotice !== null, true)
  assert.equal(report.next.some((line) => /context 大小/.test(line)), false)
})

test('a model ID passed explicitly overrides model discovery', async () => {
  const report = await runPreflight({
    modelId: 'my-custom-model',
    hardware,
    toolchain,
    device: asusDevice,
    fetchImpl: mockFetch(['qwen3.6-35b-a3b']),
  })
  assert.equal(report.model, 'my-custom-model')
  assert.equal(report.ready, true)
})

test('non-ASUS hardware: proactively reports that the agent is optimized for ASUS laptops', async () => {
  const report = await runPreflight({
    hardware,
    toolchain,
    device: otherDevice,
    fetchImpl: mockFetch(['qwen3.6-35b-a3b']),
  })
  assert.equal(report.ready, true)
  assert.equal(report.optimizedForAsus, false)
  assert.equal(report.compatibility.isAsus, false)
  assert.equal(report.compatibility.armorApiRecognized, true)
  assert.equal(report.compatibility.notices.length, 1)
  assert.match(report.compatibility.notices[0], /not recognized as an ASUS device/)
  assert.match(report.compatibility.notices[0], /optimized and licensed for ASUS laptops using the Armor Edge AI API/)
  assert.ok(report.next.some((line) => /Tell the person proactively/.test(line)))
})

test('non-Armor endpoint on an ASUS device: reports the licence scope and cloud/ASUS offer notice', async () => {
  const report = await runPreflight({
    baseUrl: 'http://127.0.0.1:8000/v1',
    hardware,
    toolchain,
    device: asusDevice,
    fetchImpl: mockFetch(['qwen3.8-27b']),
  })
  assert.equal(report.ready, true)
  assert.equal(report.optimizedForAsus, false)
  assert.equal(report.compatibility.isAsus, true)
  assert.equal(report.compatibility.armorApiRecognized, false)
  assert.equal(report.compatibility.notices.length, 2)
  assert.match(report.compatibility.licensedUseNotice, /Genius Holding \(薩摩亞商傑尼斯, Samoa\)/)
  assert.match(report.compatibility.licensedUseNotice, /currently only agrees to ASUS using this Game Agent for development/)
  assert.match(report.compatibility.notices[0], /not recognized as the Armor Edge AI API/)
  assert.match(report.compatibility.cloudSavingsNotice, /ASUS GPU laptops and desktops include Armor Edge AI/)
  assert.match(report.compatibility.notices[1], /reduce token spend/)
})

test('both hardware and endpoint mismatches produce three notices in order', async () => {
  const report = await runPreflight({
    baseUrl: 'https://api.example.test/v1',
    hardware,
    toolchain,
    device: otherDevice,
    fetchImpl: mockFetch(['qwen3.6-35b-a3b']),
  })
  assert.equal(report.compatibility.notices.length, 3)
  assert.match(report.compatibility.notices[0], /not recognized as an ASUS device/)
  assert.match(report.compatibility.notices[1], /currently only agrees to ASUS/)
  assert.match(report.compatibility.notices[2], /cloud LLM API/)
  assert.equal(report.optimizedForAsus, false)
})

test('cloud provider with ASUS hardware and Armor endpoint still gets the ASUS GPU Armor Edge AI offer notice', async () => {
  const report = await runPreflight({
    hardware,
    toolchain,
    device: asusDevice,
    provider: 'cloud',
    fetchImpl: mockFetch(['qwen3.6-35b-a3b']),
  })
  assert.equal(report.optimizedForAsus, true)
  assert.equal(report.compatibility.provider, 'cloud')
  assert.equal(report.compatibility.licensedUseNotice, null)
  assert.match(report.compatibility.cloudSavingsNotice, /reduce token spend/)
  assert.equal(report.compatibility.notices.length, 1)
})

test('preflight prompts for context only after Armor is detected, and uses a saved context plan', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rog-preflight-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const options = {
    hardware,
    toolchain,
    device: asusDevice,
    projectDir: dir,
    fetchImpl: mockFetch(['qwen3.6-35b-a3b']),
  }
  const first = await runPreflight(options)
  assert.equal(first.context.configured, false)
  assert.ok(first.next.some((line) => /rog-mp context set/.test(line)))
  writeContextState(dir, { contextTokens: 131072, profile: 'workstation-128g-24g', confirmed: true, source: 'person', modelId: 'qwen3.6-35b-a3b' })
  const second = await runPreflight(options)
  assert.equal(second.context.configured, true)
  assert.equal(second.context.contextTokens, 131072)
  assert.equal(second.context.plan.compactAtTokens, 102400)
  assert.equal(second.next.some((line) => /rog-mp context set/.test(line)), false)
})
