import {
  DEFAULT_API_KEY,
  DEFAULT_BASE_URL,
  PACKAGE_NAME,
  UPSTREAM,
} from './constants.mjs'
import { CONTEXT_PROMPT, contextSummary, readContextState } from './context-plan.mjs'
import { buildCompatibility, detectDevice, detectHardware, detectToolchain } from './hardware.mjs'
import { fetchServerProps } from './llamacpp.mjs'
import { hardwareFits, profileSummary, selectProfile, suggestModel } from './profiles.mjs'
import { UserError } from './util.mjs'

export function normalizeBaseUrl(baseUrl) {
  return String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')
}

export async function fetchModelIds({ baseUrl, apiKey, timeoutMs = 5000, fetchImpl = fetch }) {
  const url = `${normalizeBaseUrl(baseUrl)}/models`
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${apiKey ?? DEFAULT_API_KEY}` },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`)
  const body = await response.json()
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
  return rows.map((row) => (typeof row === 'string' ? row : row?.id)).filter((id) => typeof id === 'string' && id)
}

export async function runPreflight({
  profileId,
  baseUrl = DEFAULT_BASE_URL,
  apiKey = process.env.ROG_ARMOR_API_KEY || DEFAULT_API_KEY,
  modelId,
  timeoutMs = 5000,
  fetchImpl = fetch,
  hardware = detectHardware(),
  toolchain = detectToolchain(),
  device = detectDevice(),
  provider = process.env.ROG_MP_PROVIDER || null,
  projectDir = null,
} = {}) {
  const base = normalizeBaseUrl(baseUrl)
  const profile = selectProfile(hardware, profileId)
  const checks = []

  checks.push({
    id: 'node',
    ok: toolchain.node.ok,
    detail: `Node ${toolchain.node.version}${toolchain.node.ok ? '' : ' (need 24 or newer)'}`,
    next: toolchain.node.ok ? null : 'Tell the person to upgrade Node.js to 24 or newer; do not install it yourself.',
  })

  const studioVersion = toolchain.mpstudio.version
  const studioMatches = toolchain.mpstudio.installed && studioVersion === UPSTREAM.version
  checks.push({
    id: 'studio',
    ok: studioMatches,
    detail: toolchain.mpstudio.installed
      ? `MotionPad Studio ${studioVersion}${studioMatches ? '' : ` (preset pins ${UPSTREAM.version})`}`
      : 'MotionPad Studio is not installed or not on PATH',
    next: studioMatches
      ? null
      : toolchain.mpstudio.installed
        ? `Run npm install -g motionpad-studio@${UPSTREAM.version} or update the preset pin after testing the new version.`
        : 'Tell the person to install motionpad-studio (npm install -g motionpad-studio); then rerun preflight.',
  })

  checks.push({
    id: 'chrome',
    ok: toolchain.chrome.found,
    detail: toolchain.chrome.found ? `browser: ${toolchain.chrome.path}` : 'Chrome/Chromium was not found',
    next: toolchain.chrome.found ? null : 'Tell the person to install Chrome or set MPSTUDIO_BROWSER to a Chrome/Chromium executable.',
  })

  const fits = hardwareFits(profile, hardware)
  checks.push({
    id: 'hardware',
    ok: fits,
    detail: `${hardware.ramGB} GB RAM, ${hardware.vramGB} GB VRAM${hardware.gpuName ? ` (${hardware.gpuName})` : ''}; profile ${profile.id} needs ${profile.hardware.minRamGB} GB RAM + ${profile.hardware.minVramGB} GB VRAM`,
    next: fits ? null : 'Choose a lower profile with --profile or use the edge profile; do not promise 128K context on this machine.',
  })

  let modelIds = []
  let armorError = null
  try {
    modelIds = await fetchModelIds({ baseUrl: base, apiKey, timeoutMs, fetchImpl })
  } catch (error) {
    armorError = error?.name === 'TimeoutError' ? `timed out after ${timeoutMs} ms` : error.message
  }
  checks.push({
    id: 'armor',
    ok: armorError === null,
    detail: armorError === null ? `Armor EdgeAI API reachable at ${base} (${modelIds.length} model(s))` : `Armor EdgeAI API not reachable at ${base}: ${armorError}`,
    next: armorError === null ? null : 'Start Armor EdgeAI, load the model in AI Chat, and confirm the API configuration page shows this base URL.',
  })

  const selectedModel = modelId || suggestModel(profile, modelIds)
  checks.push({
    id: 'model',
    ok: Boolean(selectedModel),
    detail: selectedModel
      ? `model: ${selectedModel}${modelId ? ' (from --model)' : ' (suggested from /models)'}`
      : modelIds.length > 0
        ? `no model matched profile ${profile.id}; pass --model <id from Armor API page>`
        : 'no model selected',
    next: selectedModel ? null : 'Copy the model ID from Armor EdgeAI API configuration and pass --model <id>.',
  })

  const armorReachable = armorError === null
  // llama.cpp reports the context it actually loaded; /v1/models only carries the training context.
  const server = armorReachable ? await fetchServerProps({ baseUrl: base, apiKey, timeoutMs, fetchImpl }) : null
  const compatibility = buildCompatibility({ device, baseUrl: base, armorReachable, provider })
  const ready = checks.every((check) => check.ok)
  const nextChecks = checks.filter((check) => !check.ok && check.next).map((check) => check.next)
  const compatibilityNext = compatibility.notices.map((notice) => `Tell the person proactively: ${notice}`)
  const contextState = projectDir ? readContextState(projectDir) : null
  const context = {
    ...contextSummary(contextState),
    prompt: CONTEXT_PROMPT,
    projectDir: projectDir ?? null,
    detectedContextTokens: server?.nCtx ?? null,
    detectedSource: server?.nCtx ? `llama.cpp ${server.source}` : null,
    serverSlots: server?.totalSlots ?? null,
  }
  const contextNext = []
  if (armorReachable && !context.configured) {
    contextNext.push(
      server?.nCtx
        ? `Armor Edge AI reports a loaded context of ${server.nCtx} tokens. Tell the person in one sentence and, unless they object, run \`rog-mp context set --detected --project .\`. Do not ask them to look it up.`
        : `Armor Edge AI API detected. Ask the person proactively: "${CONTEXT_PROMPT}" Then run \`rog-mp context set <tokens> --project .\` (or add --unconfirmed if they do not know).`,
    )
  }
  if (context.configured && server?.nCtx && server.nCtx < context.contextTokens) {
    contextNext.push(`The recorded context (${context.contextTokens}) is larger than what the server loaded (${server.nCtx}). Run \`rog-mp context set --detected --project .\` so compaction happens in time.`)
  }
  if (server?.totalSlots > 1) {
    contextNext.push(`The server runs ${server.totalSlots} parallel slots. If it splits the context across slots, one request gets about ${Math.floor((server.nCtx ?? 0) / server.totalSlots)} tokens; one slot is best for a single coding agent.`)
  }
  const readyNext = [
    'Run `rog-mp probe --json` once to verify tool calling, streaming, vision, and generation speed before the first game.',
  ]
  return {
    package: PACKAGE_NAME,
    at: new Date().toISOString(),
    ready,
    optimizedForAsus: compatibility.optimizedForAsus,
    compatibility,
    context,
    profile: profileSummary(profile),
    hardware,
    toolchain,
    api: { baseUrl: base, reachable: armorReachable, modelIds, server },
    model: selectedModel,
    checks,
    next: [...compatibilityNext, ...contextNext, ...(ready ? readyNext : nextChecks)],
  }
}

export function formatPreflight(report) {
  const lines = []
  lines.push(`ROG MotionPad preflight: ${report.ready ? 'READY' : 'NOT READY'}`)
  lines.push(`target: ${report.compatibility?.statement ?? 'Optimized for ASUS laptops with the Armor Edge AI API.'}`)
  lines.push(`optimized for ASUS + Armor Edge AI: ${report.optimizedForAsus ? 'yes' : 'NO'}`)
  for (const notice of report.compatibility?.notices ?? []) lines.push(`  NOTE: ${notice}`)
  lines.push(`profile: ${report.profile.id} (${report.profile.label})`)
  if (report.context?.configured) {
    lines.push(`context: ${report.context.contextTokens} tokens (${report.context.confirmed ? 'confirmed' : 'unconfirmed'}); compact at ${report.context.plan.compactAtTokens}`)
  } else if (report.context?.detectedContextTokens) {
    lines.push(`context: not recorded; server reports ${report.context.detectedContextTokens} tokens`)
  } else {
    lines.push('context: not confirmed')
  }
  if (report.profile?.thinking) lines.push(`inference: thinking ${report.profile.thinking}; ${Object.entries(report.profile.sampling ?? {}).map(([k, v]) => `${k} ${v}`).join(', ')}`)
  for (const check of report.checks) lines.push(`  [${check.ok ? 'ok' : '!!'}] ${check.id}: ${check.detail}`)
  if (report.next.length > 0) {
    lines.push('next:')
    for (const item of report.next) lines.push(`  - ${item}`)
  }
  return lines.join('\n')
}

export function requireModel(modelId) {
  if (!modelId || modelId === 'REPLACE_WITH_ARMOR_MODEL_ID') {
    throw new UserError('a real Armor model ID is required; copy it from the Armor API configuration page and pass --model <id>')
  }
  return modelId
}
