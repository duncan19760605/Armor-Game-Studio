import { dirname, join, resolve } from 'node:path'
import { buildBrief, formatBrief } from './brief.mjs'
import { buildBudget, formatBudget } from './budget.mjs'
import { startBridge } from './bridge.mjs'
import { DEFAULT_API_KEY, DEFAULT_BASE_URL, PACKAGE_NAME } from './constants.mjs'
import { CONTEXT_PROMPT, contextSummary, readContextState, writeContextState } from './context-plan.mjs'
import { detectHardware, detectToolchain } from './hardware.mjs'
import { listHosts } from './hosts/index.mjs'
import { fetchServerProps, llamaRequestFields } from './llamacpp.mjs'
import { formatInstall, installPreset, rollbackInstall, validateInstallHome } from './install.mjs'
import { formatPreflight, fetchModelIds, normalizeBaseUrl, runPreflight } from './preflight.mjs'
import { formatProbe, runProbe } from './probe.mjs'
import { getProfile, selectProfile, suggestModel } from './profiles.mjs'
import { updateStatusFile } from './status-update.mjs'
import { ensureDir, parseArgs, resolvePath, UserError, atomicWrite } from './util.mjs'

const VERSION = '0.4.0'

const HELP = `ROG MotionPad Studio Agent preset (${PACKAGE_NAME} ${VERSION})

Usage: rog-mp <command> [options]

Commands:
  preflight                 Check hardware, tools, Armor API, model, context status, and version pin
    [--profile <id>] [--base-url <url>] [--model <id>] [--project <dir>] [--provider <armor|cloud|other-edge>] [--json]
  probe                     Verify chat, streaming, tool calls and the tool-result loop, vision, thinking control,
                            prompt-processing speed, prefix-cache reuse, and generation speed
    [--profile <id>] [--base-url <url>] [--model <id>] [--stress-context <tokens>] [--tool-trials <n>]
    [--cache-prefix <tokens|0>] [--thinking on|off] [--out <file>] [--json]
  brief [dir]               Compact project state: notes, context plan, last check, screenshots, next step
    [--json]
  budget [dir]              Estimated tokens used by the fixed agent text and what is left before compaction
    [--json]
  context show|set <tokens> Show or set the confirmed Armor context and write the compaction plan
    [--project <dir>] [--profile <id>] [--model <id>] [--unconfirmed] [--detected [--base-url <url>]] [--json]
  status-update [dir]       Refresh managed facts in status-update.md; agent notes are preserved
    [--json]
  install --host <host>     Plan or apply a host adapter (dry run unless --apply)
    [--home <dir>] [--project <dir>] [--profile <id>] [--model <id>]
    [--base-url <url>] [--bridge-url <url>] [--context <tokens>] [--with-mcp] [--apply] [--provider <armor|cloud|other-edge>] [--json]
    [--local]               Claude only: also write an opt-in settings file that runs Claude Code on the Armor model
  rollback --host <host>    Restore files from the last applied install manifest
    [--home <dir>] [--json]
  bridge                    Experimental loopback Responses-to-chat bridge for Codex
    [--port <n>] [--upstream <url>] [--host 127.0.0.1] [--profile <id>] [--thinking on|off]
  hosts                     List supported coding-agent hosts
  --version, --help

Hosts: opencode, codex, claude, dsh, hermes, pi
Environment: ROG_ARMOR_BASE_URL, ROG_ARMOR_API_KEY, ROG_ARMOR_MODEL, ROG_BRIDGE_URL, ROG_MP_PROVIDER
Notes: On loopback, any non-empty API key works for Armor. Never put a real LAN key in a project or log.
Models: Qwen 4 35B-A3B, Qwen 3.8 27B, Qwen 3.6 35B-A3B (profile order; edge prefers Qwen 3.6).
Compaction: 25/32 of context (128K -> 100K). Confirm the real context with the person and run \`rog-mp context set\`.

Target: optimized for ASUS laptops with the Armor Edge AI API. On non-ASUS hardware or a non-Armor endpoint, preflight, probe and install proactively report the mismatch.
Licence: proprietary IP collaboration between Genius Holding (薩摩亞商傑尼斯, Samoa; Armor EdgeAI and MotionPad) and ASUS; Genius Holding currently only agrees to ASUS using this Game Agent for development. See LICENSE.md.
`

function output(value, asJson, formatter) {
  if (asJson) process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
  else process.stdout.write(`${formatter ? formatter(value) : value}\n`)
}

function apiKeyFromEnv() {
  return process.env.ROG_ARMOR_API_KEY || DEFAULT_API_KEY
}

async function cmdPreflight(values) {
  const report = await runPreflight({
    profileId: values.profile,
    baseUrl: values['base-url'] ?? process.env.ROG_ARMOR_BASE_URL ?? DEFAULT_BASE_URL,
    apiKey: apiKeyFromEnv(),
    modelId: values.model ?? process.env.ROG_ARMOR_MODEL,
    timeoutMs: values.timeout ? Number(values.timeout) : 5000,
    hardware: detectHardware(),
    toolchain: detectToolchain(),
    provider: values.provider ?? process.env.ROG_MP_PROVIDER ?? null,
    projectDir: resolve(values.project ?? '.'),
  })
  output(report, Boolean(values.json), formatPreflight)
  return report.ready ? 0 : 1
}

function formatContext(summary) {
  if (!summary.configured) return `context: not confirmed\nAsk the person: ${CONTEXT_PROMPT}\nThen run: rog-mp context set <tokens> --project .`
  const plan = summary.plan
  return [
    `context: ${summary.contextTokens} tokens (${summary.confirmed ? 'confirmed' : 'unconfirmed'}, source: ${summary.source})`,
    `compact at: ${plan.compactAtTokens} tokens; task slice target: ${plan.taskSliceTokens}; reserve: ${plan.reserveTokens}`,
    `model: ${summary.modelId ?? 'not recorded'}`,
    'next: work one phase at a time; update status-update.md before compaction and at session end.',
  ].join('\n')
}

async function resolveProbeModel(values, { profile, baseUrl, apiKey, hardware, fetchImpl = fetch }) {
  if (values.model) return values.model
  if (process.env.ROG_ARMOR_MODEL) return process.env.ROG_ARMOR_MODEL
  let ids
  try {
    ids = await fetchModelIds({ baseUrl, apiKey, timeoutMs: 5000, fetchImpl })
  } catch (error) {
    throw new UserError(`cannot list Armor models at ${normalizeBaseUrl(baseUrl)}: ${error.message}. Start Armor EdgeAI and load the model, or pass --model <id>.`, 1)
  }
  const selected = suggestModel(profile, ids)
  if (!selected) throw new UserError(`Armor at ${normalizeBaseUrl(baseUrl)} returned no models; load a model and pass --model <id>.`, 1)
  return selected
}

const commands = {
  async preflight(values) {
    return cmdPreflight(values)
  },

  async probe(values) {
    const hardware = detectHardware()
    const profile = selectProfile(hardware, values.profile)
    const baseUrl = values['base-url'] ?? process.env.ROG_ARMOR_BASE_URL ?? DEFAULT_BASE_URL
    const apiKey = apiKeyFromEnv()
    const model = await resolveProbeModel(values, { profile, baseUrl, apiKey, hardware })
    const report = await runProbe({
      profileId: profile.id,
      baseUrl,
      apiKey,
      model,
      hardware,
      stressContext: values['stress-context'] ?? null,
      toolTrials: values['tool-trials'] ?? 3,
      cachePrefixTokens: values['cache-prefix'] !== undefined ? Number.parseInt(values['cache-prefix'], 10) || 0 : 4096,
      thinking: values.thinking,
      timeoutMs: values['timeout-ms'] ? Number(values['timeout-ms']) : undefined,
    })
    const out = resolvePath(values.out ?? join('.rog-motionpad', 'probe.json'))
    ensureDir(dirname(out))
    atomicWrite(out, `${JSON.stringify(report, null, 2)}\n`)
    if (values.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    else {
      process.stdout.write(`${formatProbe(report)}\nreport: ${out}\n`)
    }
    return report.ready ? 0 : 1
  },

  async brief(values, positionals) {
    const brief = buildBrief(positionals[0] ?? '.')
    output(brief, Boolean(values.json), formatBrief)
    return 0
  },

  async budget(values, positionals) {
    const budget = buildBudget(positionals[0] ?? values.project ?? '.')
    output(budget, Boolean(values.json), formatBudget)
    return 0
  },

  async context(values, positionals) {
    const sub = positionals[0] ?? 'show'
    const projectDir = resolve(values.project ?? '.')
    if (sub === 'show') {
      const summary = contextSummary(readContextState(projectDir))
      output(summary, Boolean(values.json), formatContext)
      return 0
    }
    if (sub !== 'set') throw new UserError('context needs "show" or "set <tokens>"')
    let tokens = positionals[1]
    let source = null
    if (values.detected) {
      const baseUrl = values['base-url'] ?? process.env.ROG_ARMOR_BASE_URL ?? DEFAULT_BASE_URL
      const server = await fetchServerProps({ baseUrl, apiKey: apiKeyFromEnv() })
      if (!server?.nCtx) {
        throw new UserError(`the server at ${normalizeBaseUrl(baseUrl)} does not report its loaded context (llama.cpp GET /props); ask the person and run rog-mp context set <tokens>`, 1)
      }
      tokens = String(server.nCtx)
      source = 'server-props'
    }
    if (tokens === undefined) throw new UserError('context set needs a token count, for example: rog-mp context set 131072 --project . (or --detected to read it from the server)')
    const existing = readContextState(projectDir)
    const profileKey = values.profile ?? existing?.profileId
    const profile = profileKey ? getProfile(profileKey) : selectProfile(detectHardware())
    const confirmed = !values.unconfirmed
    const state = writeContextState(projectDir, {
      contextTokens: tokens,
      profile,
      confirmed,
      source: source ?? (confirmed ? 'person' : 'profile-default'),
      modelId: values.model ?? existing?.modelId ?? process.env.ROG_ARMOR_MODEL ?? null,
    })
    const brief = buildBrief(projectDir)
    const status = updateStatusFile(projectDir, { brief, contextState: state })
    const summary = { ...contextSummary(state), statusUpdate: { path: status.path, created: status.created, changed: status.changed }, projectDir }
    output(summary, Boolean(values.json), (value) => `${formatContext(value)}\nstatus-update.md: ${value.statusUpdate.path}`)
    return 0
  },

  async 'status-update'(values, positionals) {
    const projectDir = resolve(positionals[0] ?? '.')
    const brief = buildBrief(projectDir)
    const result = updateStatusFile(projectDir, { brief, contextState: readContextState(projectDir) })
    output(result, Boolean(values.json), (value) => `${value.created ? 'created' : 'updated'} ${value.path}${value.changed ? '' : ' (no change)'}`)
    return 0
  },

  async install(values) {
    if (!values.host) throw new UserError('install needs --host <opencode|codex|claude|dsh|hermes|pi>')
    const home = values.home ? validateInstallHome(values.home) : validateInstallHome(undefined)
    const projectDir = resolve(values.project ?? '.')
    const result = await installPreset({
      host: values.host,
      home,
      projectDir,
      profileId: values.profile,
      modelId: values.model,
      baseUrl: values['base-url'] ?? process.env.ROG_ARMOR_BASE_URL ?? DEFAULT_BASE_URL,
      bridgeUrl: values['bridge-url'] ?? process.env.ROG_BRIDGE_URL ?? undefined,
      apiKey: apiKeyFromEnv(),
      context: values.context,
      withMcp: Boolean(values['with-mcp']),
      apply: Boolean(values.apply),
      provider: values.provider ?? process.env.ROG_MP_PROVIDER ?? null,
      local: Boolean(values['local']),
    })
    output(result, Boolean(values.json), formatInstall)
    return 0
  },

  async rollback(values) {
    if (!values.host) throw new UserError('rollback needs --host <opencode|codex|claude|dsh|hermes|pi>')
    const home = values.home ? validateInstallHome(values.home) : validateInstallHome(undefined)
    const result = rollbackInstall({ host: values.host, home })
    output(result, Boolean(values.json), (r) => `ROLLED BACK ${r.host}: ${r.restored.length} path(s) restored`)
    return 0
  },

  async bridge(values) {
    const host = values.host ?? '127.0.0.1'
    if (!['127.0.0.1', '::1', 'localhost'].includes(host)) {
      throw new UserError('bridge only binds to loopback (127.0.0.1, ::1, or localhost)')
    }
    const port = values.port ? Number(values.port) : 2919
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UserError('--port must be an integer from 1 to 65535')
    const profile = selectProfile(detectHardware(), values.profile)
    const fields = llamaRequestFields(profile, values.thinking)
    const info = await startBridge({
      port,
      host,
      upstreamBaseUrl: values.upstream ?? process.env.ROG_ARMOR_BASE_URL ?? DEFAULT_BASE_URL,
      defaults: { ...fields, parallel_tool_calls: Boolean(profile.parallelToolCalls) },
    })
    process.stdout.write(`rog-mp bridge listening at ${info.url} -> ${info.upstream} (loopback only; Ctrl+C to stop)\n`)
    process.stdout.write(`profile ${profile.id}: thinking ${fields.chat_template_kwargs.enable_thinking ? 'on' : 'off'}; temperature ${fields.temperature}, top_p ${fields.top_p}, top_k ${fields.top_k}, min_p ${fields.min_p} (used when Codex does not set them)\n`)
    await new Promise((resolveStop) => {
      const stop = () => info.server.close(() => resolveStop())
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
    })
    return 0
  },

  async hosts(values) {
    const hosts = listHosts()
    output(hosts, Boolean(values.json), (rows) => rows.map((row) => `${row.id}: ${row.label}`).join('\n'))
    return 0
  },
}

const BOOLEAN_FLAGS = ['json', 'apply', 'with-mcp', 'help', 'version', 'unconfirmed', 'detected', 'local']

export async function main(argv) {
  let parsed
  try {
    parsed = parseArgs(argv, BOOLEAN_FLAGS)
  } catch (error) {
    process.stderr.write(`error: ${error.message}\n`)
    return 2
  }
  const { values, positionals } = parsed
  if (values.version) {
    process.stdout.write(`${VERSION}\n`)
    return 0
  }
  if (values.help || positionals.length === 0) {
    process.stdout.write(HELP)
    return values.help ? 0 : 2
  }
  const [command, ...rest] = positionals
  const handler = commands[command]
  if (!handler) {
    process.stderr.write(`error: unknown command "${command}"\n\n${HELP}`)
    return 2
  }
  try {
    return await handler(values, rest)
  } catch (error) {
    if (values.json) process.stdout.write(`${JSON.stringify({ ok: false, error: error.message, exitCode: error instanceof UserError ? error.exitCode : 1 }, null, 2)}\n`)
    else process.stderr.write(`error: ${error.message}\n`)
    return error instanceof UserError ? error.exitCode : 1
  }
}
