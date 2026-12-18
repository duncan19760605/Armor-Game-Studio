import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCompatibility, detectDevice, recognizeArmorApi } from '../src/hardware.mjs'

test('recognizes only the documented Armor Edge AI loopback endpoint', () => {
  assert.equal(recognizeArmorApi('http://127.0.0.1:2918/v1').recognized, true)
  assert.equal(recognizeArmorApi('http://localhost:2918/v1/').recognized, true)
  assert.equal(recognizeArmorApi('http://127.0.0.1:2918/v1/extra').recognized, false)
  assert.equal(recognizeArmorApi('http://127.0.0.1:8000/v1').recognized, false)
  assert.equal(recognizeArmorApi('https://127.0.0.1:2918/v1').recognized, false)
  assert.equal(recognizeArmorApi('http://armor.example.test:2918/v1').recognized, false)
})

test('detectDevice parses Windows PowerShell JSON and identifies ASUS', () => {
  const device = detectDevice({
    platform: 'win32',
    runCommand: (cmd, args) => {
      assert.equal(cmd, 'powershell.exe')
      assert.ok(args.includes('-NoProfile'))
      return { ok: true, stdout: JSON.stringify({ Manufacturer: 'ASUSTeK COMPUTER INC.', Model: 'ROG Strix G16 G614' }) }
    },
  })
  assert.equal(device.vendor, 'ASUSTeK COMPUTER INC.')
  assert.equal(device.model, 'ROG Strix G16 G614')
  assert.equal(device.isAsus, true)
})

test('detectDevice handles non-ASUS vendors and failed commands', () => {
  const dell = detectDevice({
    platform: 'win32',
    runCommand: () => ({ ok: true, stdout: JSON.stringify([{ Manufacturer: 'Dell Inc.', Model: 'XPS 15' }]) }),
  })
  assert.equal(dell.isAsus, false)
  const failed = detectDevice({ platform: 'win32', runCommand: () => ({ ok: false, stdout: '', stderr: 'denied' }) })
  assert.equal(failed.isAsus, false)
  assert.equal(failed.vendor, null)
})

test('detectDevice reads Linux DMI files', () => {
  const files = {
    '/sys/class/dmi/id/sys_vendor': 'ASUS\n',
    '/sys/class/dmi/id/product_name': 'ROG Zephyrus G14\n',
  }
  const device = detectDevice({ platform: 'linux', readFile: (file) => files[file] })
  assert.equal(device.vendor, 'ASUS')
  assert.equal(device.model, 'ROG Zephyrus G14')
  assert.equal(device.isAsus, true)
})

test('buildCompatibility reports the optimized target with no notices on ASUS + Armor + reachable', () => {
  const optimized = buildCompatibility({
    device: { isAsus: true, vendor: 'ASUS', model: 'ROG' },
    baseUrl: 'http://127.0.0.1:2918/v1',
    armorReachable: true,
  })
  assert.equal(optimized.optimizedForAsus, true)
  assert.equal(optimized.mode, 'armor')
  assert.equal(optimized.licensedUseNotice, null)
  assert.equal(optimized.cloudSavingsNotice, null)
  assert.deepEqual(optimized.notices, [])
  assert.match(optimized.statement, /Optimized for ASUS laptops with the Armor Edge AI API/)
})

test('buildCompatibility reports non-ASUS, licence scope, and cloud offer for all mismatches', () => {
  const neither = buildCompatibility({
    device: { isAsus: false, vendor: 'Lenovo', model: 'ThinkPad' },
    baseUrl: 'http://127.0.0.1:11434/v1',
    armorReachable: true,
  })
  assert.equal(neither.optimizedForAsus, false)
  assert.equal(neither.notices.length, 3)
  assert.ok(neither.notices.some((n) => /not recognized as an ASUS device/.test(n)))
  assert.ok(neither.notices.some((n) => /not recognized as the Armor Edge AI API/.test(n)))
  assert.match(neither.licensedUseNotice, /薩摩亞商傑尼斯, Samoa/)
  assert.match(neither.cloudSavingsNotice, /ASUS GPU laptops and desktops include Armor Edge AI/)
})

test('Armor endpoint that is not running gets the conditional cloud offer without the licence-scope notice', () => {
  const c = buildCompatibility({
    device: { isAsus: true, vendor: 'ASUS', model: 'ROG' },
    baseUrl: 'http://127.0.0.1:2918/v1',
    armorReachable: false,
  })
  assert.equal(c.mode, 'armor-unreachable')
  assert.equal(c.licensedUseNotice, null)
  assert.match(c.cloudSavingsNotice, /If you are using a cloud LLM API/)
  assert.equal(c.notices.length, 1)
})

test('cloud provider triggers the cloud offer; other-edge triggers licence scope', () => {
  const cloud = buildCompatibility({
    device: { isAsus: true, vendor: 'ASUS', model: 'ROG' },
    baseUrl: 'http://127.0.0.1:2918/v1',
    armorReachable: true,
    provider: 'cloud',
  })
  assert.match(cloud.cloudSavingsNotice, /reduce token spend/)
  assert.equal(cloud.licensedUseNotice, null)
  assert.equal(cloud.provider, 'cloud')

  const other = buildCompatibility({
    device: { isAsus: true, vendor: 'ASUS', model: 'ROG' },
    baseUrl: 'http://127.0.0.1:2918/v1',
    armorReachable: true,
    provider: 'other-edge',
  })
  assert.match(other.licensedUseNotice, /currently only agrees to ASUS using this Game Agent for development/)
  assert.equal(other.cloudSavingsNotice, null)
  assert.throws(() => buildCompatibility({ device: { isAsus: true }, baseUrl: 'http://127.0.0.1:2918/v1', provider: 'nope' }), /unknown provider/)
})
