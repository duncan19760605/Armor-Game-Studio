import { copyFileSync, existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, relative, resolve, sep } from 'node:path'
import {
  DEFAULT_API_KEY,
  DEFAULT_BASE_URL,
  DEFAULT_BRIDGE_URL,
  PLACEHOLDER_MODEL,
  PRESET_DIR_NAME,
} from './constants.mjs'
import { buildContextPlan, readContextState, writeContextState } from './context-plan.mjs'
import { loadCore } from './core-assets.mjs'
import { buildCompatibility, detectDevice, detectHardware } from './hardware.mjs'
import { getHost } from './hosts/index.mjs'
import { fetchModelIds, normalizeBaseUrl } from './preflight.mjs'
import { selectProfile, suggestModel } from './profiles.mjs'
import {
  UserError,
  atomicWrite,
  compactTimestamp,
  ensureDir,
  exists,
  isFile,
  readJson,
  resolvePath,
} from './util.mjs'

function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child))
  return rel !== '' && !rel.startsWith('..') && !rel.startsWith(sep) && rel !== '..'
}

async function resolveInstallModel({ explicit, baseUrl, apiKey, profile, fetchImpl }) {
  if (explicit) return { modelId: explicit, source: 'option' }
  if (process.env.ROG_ARMOR_MODEL) return { modelId: process.env.ROG_ARMOR_MODEL, source: 'env' }
  try {
    const ids = await fetchModelIds({ baseUrl, apiKey, timeoutMs: 1500, fetchImpl })
    const suggested = suggestModel(profile, ids)
    if (suggested) return { modelId: suggested, source: 'discovered' }
  } catch {}
  return { modelId: PLACEHOLDER_MODEL, source: 'placeholder' }
}

export async function installPreset({
  host: hostId,
  home = homedir(),
  projectDir = process.cwd(),
  profileId,
  modelId,
  baseUrl = process.env.ROG_ARMOR_BASE_URL || DEFAULT_BASE_URL,
  bridgeUrl = process.env.ROG_BRIDGE_URL || DEFAULT_BRIDGE_URL,
  apiKey = process.env.ROG_ARMOR_API_KEY || DEFAULT_API_KEY,
  context,
  withMcp = false,
  apply = false,
  hardware = detectHardware(),
  device = detectDevice(),
  fetchImpl = fetch,
  provider = process.env.ROG_MP_PROVIDER || null,
  local = false,
} = {}) {
  const host = getHost(hostId)
  if (!host) throw new UserError(`unknown host "${hostId}"; available: opencode, codex, claude, dsh, hermes, pi`)
  if (local && host.id !== 'claude') throw new UserError('--local only applies to --host claude; the other hosts already use the local Armor model')
  const profile = selectProfile(hardware, profileId)
  const homePath = resolve(home)
  const projectPath = resolve(projectDir)
  const base = normalizeBaseUrl(baseUrl)
  const bridge = normalizeBaseUrl(bridgeUrl)
  const compatibility = buildCompatibility({ device, baseUrl: base, provider: local ? 'armor' : provider })
  const resolved = await resolveInstallModel({ explicit: modelId, baseUrl: base, apiKey, profile, fetchImpl })
  if (resolved.modelId === PLACEHOLDER_MODEL) resolved.modelId = PLACEHOLDER_MODEL

  const contextExplicit = context !== undefined && context !== null
  const contextValue = contextExplicit ? Number.parseInt(context, 10) : profile.startContext
  if (!Number.isFinite(contextValue) || contextValue < 1024) throw new UserError('--context must be an integer of at least 1024 tokens')
  if (contextValue > profile.maxContextToVerify) {
    throw new UserError(`--context ${contextValue} exceeds the profile maximum to verify (${profile.maxContextToVerify})`)
  }
  const contextPlan = buildContextPlan(contextValue, profile)

  const ctx = {
    home: homePath,
    projectDir: projectPath,
    profile,
    modelId: resolved.modelId,
    baseUrl: base,
    bridgeUrl: bridge,
    context: contextValue,
    compactAtTokens: contextPlan.compactAtTokens,
    contextPlan,
    withMcp,
    localMode: Boolean(local),
    core: loadCore(),
  }
  const plan = host.plan(ctx)
  for (const file of plan.files) {
    if (!isInside(homePath, file.path)) throw new Error(`adapter produced a path outside the target home: ${file.path}`)
  }

  const actions = plan.files.map((file) => ({
    path: file.path,
    note: file.note,
    bytes: Buffer.byteLength(file.content, 'utf8'),
    existed: isFile(file.path),
  }))

  const notes = [...compatibility.notices, ...plan.notes]
  if (resolved.modelId === PLACEHOLDER_MODEL) {
    notes.unshift('No model ID was supplied or discovered. The configs contain a placeholder; rerun install with --model <id from Armor API page> after starting Armor EdgeAI.')
  }
  if (contextValue > profile.startContext) {
    notes.unshift(`Context ${contextValue} is above the profile starting value (${profile.startContext}); verify it with "rog-mp probe --stress-context ${contextValue}" before relying on it.`)
  }
  if (resolved.modelId !== PLACEHOLDER_MODEL && profile.avoidByDefault?.some((pattern) => new RegExp(pattern, 'i').test(resolved.modelId))) {
    notes.unshift(`${resolved.modelId} is on the avoid-by-default list for profile ${profile.id}; expect memory pressure on this hardware tier.`)
  }

  const result = {
    host: host.id,
    label: host.label,
    applied: false,
    home: homePath,
    projectDir: projectPath,
    profile: profile.id,
    optimizedForAsus: compatibility.optimizedForAsus,
    compatibility,
    modelId: resolved.modelId,
    modelSource: resolved.source,
    baseUrl: base,
    bridgeUrl: bridge,
    context: contextValue,
    compactAtTokens: contextPlan.compactAtTokens,
    contextPlan,
    withMcp,
    actions,
    notes,
  }
  if (!apply) return result

  const presetDir = join(homePath, PRESET_DIR_NAME)
  const backupDir = join(presetDir, 'backups', host.id, compactTimestamp())
  ensureDir(backupDir)
  const entries = []
  for (let i = 0; i < plan.files.length; i++) {
    const file = plan.files[i]
    const existed = isFile(file.path)
    let backup = null
    if (existed) {
      backup = `${String(i).padStart(2, '0')}-${basename(file.path)}`
      copyFileSync(file.path, join(backupDir, backup))
    }
    atomicWrite(file.path, file.content)
    entries.push({ path: file.path, existed, backup })
  }
  const manifestPath = join(presetDir, `install-${host.id}.json`)
  const manifest = {
    schemaVersion: 1,
    host: host.id,
    appliedAt: new Date().toISOString(),
    home: homePath,
    profile: profile.id,
    context: contextValue,
    withMcp,
    backupDir,
    entries,
  }
  atomicWrite(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

  let contextState = null
  if (readContextState(projectPath) === null || contextExplicit) {
    contextState = writeContextState(projectPath, {
      contextTokens: contextValue,
      profile,
      confirmed: contextExplicit,
      source: contextExplicit ? 'install-option' : 'profile-default',
      modelId: resolved.modelId === PLACEHOLDER_MODEL ? null : resolved.modelId,
    })
  }

  result.applied = true
  result.backupDir = backupDir
  result.manifestPath = manifestPath
  result.contextState = contextState
  result.actions = result.actions.map((action) => ({ ...action, written: true }))
  return result
}

export function rollbackInstall({ host: hostId, home = homedir() } = {}) {
  const host = getHost(hostId)
  if (!host) throw new UserError(`unknown host "${hostId}"; available: opencode, codex, claude, dsh, hermes, pi`)
  const homePath = resolve(home)
  const manifestPath = join(homePath, PRESET_DIR_NAME, `install-${host.id}.json`)
  if (!isFile(manifestPath)) throw new UserError(`no install manifest for ${host.id} at ${manifestPath}`)
  const manifest = readJson(manifestPath)
  const restored = []
  for (const entry of manifest.entries ?? []) {
    if (!isInside(homePath, entry.path)) throw new Error(`manifest entry is outside home: ${entry.path}`)
    if (entry.existed) {
      const backup = join(manifest.backupDir, entry.backup)
      if (!isFile(backup)) throw new Error(`backup file is missing: ${backup}`)
      atomicWrite(entry.path, readFileSync(backup))
    } else if (existsSync(entry.path)) {
      rmSync(entry.path, { force: true })
    }
    restored.push(entry.path)
  }
  rmSync(manifestPath, { force: true })
  return { host: host.id, rolledBack: true, manifestPath, restored }
}

export function formatInstall(result) {
  const lines = []
  lines.push(`${result.applied ? 'INSTALLED' : 'DRY RUN'} ${result.label} (profile ${result.profile}, model ${result.modelId}, context ${result.context})`)
  for (const action of result.actions) {
    lines.push(`  ${action.existed ? 'update' : 'create'} ${action.path}  [${action.note}]`)
  }
  if (result.notes.length > 0) {
    lines.push('notes:')
    for (const note of result.notes) lines.push(`  - ${note}`)
  }
  if (!result.applied) lines.push('Nothing was written. Re-run with --apply to write these files (existing files are backed up first).')
  else lines.push(`backup: ${result.backupDir}`)
  return lines.join('\n')
}

export function validateInstallHome(value) {
  const p = resolvePath(value ?? homedir())
  if (!existsSync(p)) throw new UserError(`home directory does not exist: ${p}`)
  if (!statSync(p).isDirectory()) throw new UserError(`home is not a directory: ${p}`)
  return p
}
