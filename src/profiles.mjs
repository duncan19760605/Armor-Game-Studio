import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PACKAGE_ROOT } from './constants.mjs'
import { UserError, readJson } from './util.mjs'

const PROFILE_DIR = join(PACKAGE_ROOT, 'profiles')

let cached = null

export function loadProfiles() {
  if (cached) return cached
  const profiles = readdirSync(PROFILE_DIR)
    .filter((name) => name.endsWith('.json'))
    .map((name) => readJson(join(PROFILE_DIR, name)))
    .sort((a, b) => a.hardware.minRamGB - b.hardware.minRamGB || a.hardware.minVramGB - b.hardware.minVramGB)
  cached = profiles
  return profiles
}

export function getProfile(id) {
  const profile = loadProfiles().find((p) => p.id === id)
  if (!profile) {
    throw new UserError(`unknown profile "${id}"; available: ${loadProfiles().map((p) => p.id).join(', ')}`)
  }
  return profile
}

// Installed "64 GB" and "24 GB" hardware reports a little less after firmware reservation and GiB conversion.
const RAM_TOLERANCE_GB = 1.5
const VRAM_TOLERANCE_GB = 0.6

export function hardwareFits(profile, hardware) {
  const ram = Number(hardware?.ramGB ?? 0)
  const vram = Number(hardware?.vramGB ?? 0)
  return (
    ram >= profile.hardware.minRamGB - RAM_TOLERANCE_GB &&
    vram >= profile.hardware.minVramGB - VRAM_TOLERANCE_GB
  )
}

/** Pick the strongest profile the machine meets, or the entry profile when none is met. */
export function selectProfile(hardware, requestedId = undefined) {
  if (requestedId) return getProfile(requestedId)
  const profiles = loadProfiles()
  const matching = profiles.filter((p) => hardwareFits(p, hardware))
  if (matching.length > 0) return matching[matching.length - 1]
  return profiles[0]
}

/** Heuristic only; the operator can always pass --model explicitly. */
export function suggestModel(profile, modelIds) {
  const ids = Array.isArray(modelIds) ? modelIds.filter((id) => typeof id === 'string' && id) : []
  if (ids.length === 0) return null
  for (const pattern of profile.modelPreferences ?? []) {
    const re = new RegExp(pattern, 'i')
    const found = ids.find((id) => re.test(id))
    if (found) return found
  }
  for (const pattern of profile.avoidByDefault ?? []) {
    const re = new RegExp(pattern, 'i')
    const allowed = ids.filter((id) => !re.test(id))
    if (allowed.length > 0) return allowed[0]
  }
  return ids[0]
}

// Qwen model-card recommendations. llama-server's own defaults (min_p 0.05, top_k 40, temp 0.8) differ,
// so the preset always sends these explicitly.
const DEFAULT_SAMPLING = Object.freeze({
  nonThinking: Object.freeze({ temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 1 }),
  thinking: Object.freeze({ temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 1 }),
})
const SAMPLING_KEYS = ['temperature', 'top_p', 'top_k', 'min_p', 'presence_penalty']

/**
 * Inference settings for a profile: whether Qwen thinking is on and the sampling parameters that go with it.
 * `override` ("on" | "off") lets a caller force the mode.
 */
export function samplingFor(profile, override = undefined) {
  const mode = override ?? profile?.thinking ?? 'off'
  if (mode !== 'on' && mode !== 'off') throw new UserError(`thinking must be "on" or "off", got "${mode}"`)
  const thinking = mode === 'on'
  const source = profile?.sampling?.[thinking ? 'thinking' : 'nonThinking'] ?? {}
  const fallback = DEFAULT_SAMPLING[thinking ? 'thinking' : 'nonThinking']
  const params = {}
  for (const key of SAMPLING_KEYS) {
    const value = Number.isFinite(source[key]) ? source[key] : fallback[key]
    params[key] = value
  }
  return { thinking, params }
}

export function profileSummary(profile) {
  const sampling = samplingFor(profile)
  return {
    id: profile.id,
    label: profile.label,
    hardware: profile.hardware,
    startContext: profile.startContext,
    maxContextToVerify: profile.maxContextToVerify,
    maxOutputTokens: profile.maxOutputTokens,
    compactRatio: profile.compactRatio,
    thinking: sampling.thinking ? 'on' : 'off',
    sampling: sampling.params,
  }
}
