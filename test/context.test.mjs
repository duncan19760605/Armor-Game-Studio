import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  buildContextPlan,
  contextStatePath,
  contextSummary,
  readContextState,
  writeContextState,
} from '../src/context-plan.mjs'
import { getProfile } from '../src/profiles.mjs'

test('compaction threshold is 25/32 of context; 128K -> 100K', () => {
  const plan128 = buildContextPlan(131072, getProfile('workstation-128g-24g'))
  assert.equal(plan128.compactAtTokens, 102400)
  assert.equal(plan128.taskSliceTokens, 51200)
  assert.equal(plan128.reserveTokens, 28672)
  assert.equal(plan128.compactRatio, 0.78125)

  const plan64 = buildContextPlan(65536, getProfile('full-64g-16g'))
  assert.equal(plan64.compactAtTokens, 51200)
  assert.equal(plan64.taskSliceTokens, 25600)

  const plan32 = buildContextPlan(32768, getProfile('edge-32g-12g'))
  assert.equal(plan32.compactAtTokens, 25600)
  assert.equal(plan32.taskSliceTokens, 12800)
})

test('arbitrary context and invalid values', () => {
  assert.equal(buildContextPlan(100000).compactAtTokens, 78125)
  assert.throws(() => buildContextPlan(100), /between 1024 and 4194304/)
  assert.throws(() => buildContextPlan('abc'), /between 1024 and 4194304/)
  assert.throws(() => buildContextPlan('131072.5'), /between 1024 and 4194304/)
})

test('write and read context state; unconfirmed profile default is marked', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rog-context-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.equal(readContextState(dir), null)
  const missing = contextSummary(null)
  assert.equal(missing.configured, false)
  assert.equal(missing.promptNeeded, true)
  assert.match(missing.prompt, /context 大小/)

  const state = writeContextState(dir, {
    contextTokens: 131072,
    profile: 'workstation-128g-24g',
    confirmed: true,
    source: 'person',
    modelId: 'qwen4-35b-a3b',
  })
  assert.equal(state.plan.compactAtTokens, 102400)
  assert.equal(state.confirmed, true)
  assert.equal(state.modelId, 'qwen4-35b-a3b')
  const read = readContextState(dir)
  assert.equal(read.contextTokens, 131072)
  assert.equal(read.profileId, 'workstation-128g-24g')
  assert.equal(read.plan.compactAtTokens, 102400)
  assert.equal(contextSummary(read).confirmed, true)
  assert.equal(contextStatePath(dir).endsWith(join('.rog-motionpad', 'context.json')), true)

  writeContextState(dir, { contextTokens: 32768, profile: 'edge-32g-12g', confirmed: false, source: 'profile-default' })
  const unconfirmed = readContextState(dir)
  assert.equal(unconfirmed.confirmed, false)
  assert.equal(unconfirmed.source, 'profile-default')
  assert.equal(unconfirmed.plan.compactAtTokens, 25600)
})
