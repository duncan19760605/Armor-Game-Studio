import assert from 'node:assert/strict'
import test from 'node:test'
import { getProfile, loadProfiles, selectProfile, suggestModel } from '../src/profiles.mjs'

test('loads the three hardware profiles in ascending order', () => {
  const ids = loadProfiles().map((p) => p.id)
  assert.deepEqual(ids, ['edge-32g-12g', 'full-64g-16g', 'workstation-128g-24g'])
})

test('selects the strongest profile the hardware meets', () => {
  assert.equal(selectProfile({ ramGB: 16, vramGB: 8 }).id, 'edge-32g-12g')
  assert.equal(selectProfile({ ramGB: 32, vramGB: 12 }).id, 'edge-32g-12g')
  assert.equal(selectProfile({ ramGB: 64, vramGB: 16 }).id, 'full-64g-16g')
  assert.equal(selectProfile({ ramGB: 128, vramGB: 24 }).id, 'workstation-128g-24g')
  assert.equal(selectProfile({ ramGB: 32, vramGB: 12 }, 'full-64g-16g').id, 'full-64g-16g')
})

test('accounts for firmware/GiB reporting drift on installed 64 GB and 24 GB hardware', () => {
  assert.equal(selectProfile({ ramGB: 63.4, vramGB: 23.9 }).id, 'full-64g-16g')
  assert.equal(selectProfile({ ramGB: 31.7, vramGB: 11.6 }).id, 'edge-32g-12g')
  assert.equal(selectProfile({ ramGB: 127.3, vramGB: 23.6 }).id, 'workstation-128g-24g')
  assert.equal(selectProfile({ ramGB: 60, vramGB: 24 }).id, 'edge-32g-12g')
})

test('edge profile prefers Qwen 3.6 35B-A3B, then Qwen 3.8 27B, then Qwen 4 35B-A3B', () => {
  const edge = getProfile('edge-32g-12g')
  const all = ['qwen4-35b-a3b', 'qwen3.8-27b', 'qwen3.6-35b-a3b']
  assert.equal(suggestModel(edge, all), 'qwen3.6-35b-a3b')
  assert.equal(suggestModel(edge, ['qwen4-35b-a3b', 'qwen3.8-27b']), 'qwen3.8-27b')
  assert.equal(suggestModel(edge, ['qwen4-35b-a3b']), 'qwen4-35b-a3b')
})

test('full profile order is Qwen 4 35B-A3B, then Qwen 3.8 27B, then Qwen 3.6 35B-A3B', () => {
  const full = getProfile('full-64g-16g')
  const all = ['qwen3.6-35b-a3b', 'qwen3.8-27b', 'qwen4-35b-a3b']
  assert.equal(suggestModel(full, all), 'qwen4-35b-a3b')
  assert.equal(suggestModel(full, ['qwen3.6-35b-a3b', 'qwen3.8-27b']), 'qwen3.8-27b')
  assert.equal(suggestModel(full, ['qwen3.6-35b-a3b']), 'qwen3.6-35b-a3b')
})

test('workstation profile order is Qwen 4 35B-A3B, then Qwen 3.8 27B, then Qwen 3.6 35B-A3B', () => {
  const workstation = getProfile('workstation-128g-24g')
  const all = ['qwen3.6-35b-a3b', 'qwen3.8-27b', 'qwen4-35b-a3b']
  assert.equal(suggestModel(workstation, all), 'qwen4-35b-a3b')
  assert.equal(suggestModel(workstation, ['qwen3.6-35b-a3b', 'qwen3.8-27b']), 'qwen3.8-27b')
  assert.equal(suggestModel(workstation, ['qwen3.6-35b-a3b']), 'qwen3.6-35b-a3b')
})

test('Qwen 3.5 and Qwen 3.6 27B are no longer in the profile preferences', () => {
  for (const { id } of loadProfiles()) {
    const profile = getProfile(id)
    assert.equal(profile.modelPreferences.some((pattern) => pattern.includes('3\\.5')), false)
    assert.equal(profile.modelPreferences.some((pattern) => /3\\\.6.*27b/.test(pattern)), false)
  }
})

test('suggestModel handles empty and unmatched lists', () => {
  const edge = getProfile('edge-32g-12g')
  assert.equal(suggestModel(edge, []), null)
  assert.equal(suggestModel(edge, ['some-other-model']), 'some-other-model')
})
