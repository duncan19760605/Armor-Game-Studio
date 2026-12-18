import { join, resolve } from 'node:path'
import { PRESET_DIR_NAME } from './constants.mjs'
import { getProfile, selectProfile } from './profiles.mjs'
import { atomicWrite, isFile, readJson, UserError } from './util.mjs'

export const CONTEXT_STATE_FILE = 'context.json'
export const COMPACT_NUMERATOR = 25
export const COMPACT_DENOMINATOR = 32
export const CONTEXT_PROMPT = 'Armor EdgeAI 目前載入的模型 context 大小是多少？（例如 32K／64K／128K，可在 Armor 的模型／API 設定查看）'

export function contextStatePath(projectDir) {
  return join(resolve(projectDir), PRESET_DIR_NAME, CONTEXT_STATE_FILE)
}

export function buildContextPlan(contextTokens, profile) {
  const tokens = Number(contextTokens)
  if (!Number.isInteger(tokens) || tokens < 1024 || tokens > 4_194_304) {
    throw new UserError('context must be an integer between 1024 and 4194304 tokens')
  }
  const compactAtTokens = Math.floor((tokens * COMPACT_NUMERATOR) / COMPACT_DENOMINATOR)
  const taskSliceTokens = Math.floor(compactAtTokens / 2)
  return {
    contextTokens: tokens,
    compactAtTokens,
    taskSliceTokens,
    reserveTokens: tokens - compactAtTokens,
    compactRatio: COMPACT_NUMERATOR / COMPACT_DENOMINATOR,
    formula: `floor(context * ${COMPACT_NUMERATOR}/${COMPACT_DENOMINATOR})`,
    guidance: [
      'Work one phase or one skill at a time; do not load the whole repository or all techniques.',
      `Compact or hand off before ${compactAtTokens} tokens (128K context = 100K threshold).`,
      'Write the session summary to status-update.md before compaction and at session end, then run `rog-mp status-update .`.',
      'Resume from `rog-mp brief .`, status-update.md, and the upstream skills instead of chat memory.',
    ],
  }
}

export function readContextState(projectDir) {
  const file = contextStatePath(projectDir)
  if (!isFile(file)) return null
  try {
    const state = readJson(file)
    if (!state || typeof state !== 'object') return null
    if (!Number.isInteger(state.contextTokens)) return null
    return state
  } catch {
    return null
  }
}

export function writeContextState(projectDir, { contextTokens, profile, confirmed = true, source = 'person', modelId = null } = {}) {
  const profileValue = typeof profile === 'string' ? getProfile(profile) : profile ?? selectProfile({ ramGB: 0, vramGB: 0 })
  const plan = buildContextPlan(contextTokens, profileValue)
  const state = {
    schemaVersion: 1,
    contextTokens: plan.contextTokens,
    confirmed: Boolean(confirmed),
    source,
    modelId: modelId ?? null,
    profileId: profileValue.id,
    updatedAt: new Date().toISOString(),
    plan,
  }
  atomicWrite(contextStatePath(projectDir), `${JSON.stringify(state, null, 2)}\n`)
  return state
}

export function contextSummary(contextState) {
  if (!contextState) {
    return {
      configured: false,
      confirmed: false,
      promptNeeded: true,
      prompt: CONTEXT_PROMPT,
      contextTokens: null,
      plan: null,
    }
  }
  const plan = buildContextPlan(contextState.contextTokens)
  return {
    configured: true,
    confirmed: Boolean(contextState.confirmed),
    source: contextState.source ?? 'unknown',
    updatedAt: contextState.updatedAt ?? null,
    modelId: contextState.modelId ?? null,
    promptNeeded: false,
    contextTokens: contextState.contextTokens,
    plan,
  }
}
