import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir, totalmem } from 'node:os'
import { join } from 'node:path'

function run(cmd, args, { timeout = 5000 } = {}) {
  try {
    const r = spawnSync(cmd, args, {
      encoding: 'utf8',
      timeout,
      windowsHide: true,
    })
    return {
      ok: r.status === 0,
      status: r.status,
      stdout: (r.stdout ?? '').trim(),
      stderr: (r.stderr ?? '').trim(),
      error: r.error?.message,
    }
  } catch (error) {
    return { ok: false, status: null, stdout: '', stderr: '', error: error.message }
  }
}

function commandFor(name, platform) {
  if (platform === 'win32') return [`${name}.cmd`, name]
  return [name]
}

export function runTool(name, args = ['--version'], platform = process.platform) {
  for (const cmd of commandFor(name, platform)) {
    let r
    if (platform === 'win32' && cmd.endsWith('.cmd')) {
      // Fixed, preset-controlled arguments only: avoid shell:true and its argument concatenation warning.
      const line = [cmd, ...args].map((part) => (/^[A-Za-z0-9_./:=+-]+$/.test(part) ? part : `"${String(part).replaceAll('"', '')}"`)).join(' ')
      r = run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line])
    } else {
      r = run(cmd, args)
    }
    if (r.ok || r.stdout || (!/not recognized|not found|ENOENT/i.test(r.stderr + (r.error ?? '')) && r.status !== null)) {
      return { ...r, command: cmd }
    }
  }
  return { ok: false, command: null, stdout: '', stderr: 'not found' }
}

function firstLine(text) {
  return (String(text ?? '').split(/\r?\n/).find((line) => line.trim()) ?? '').trim()
}

export function detectHardware({ platform = process.platform, totalMemoryBytes = totalmem(), runCommand = run } = {}) {
  const ramGB = Math.round((totalMemoryBytes / 1024 ** 3) * 10) / 10
  let gpuName = null
  let vramGB = 0
  const nvidia = runCommand('nvidia-smi', [
    '--query-gpu=name,memory.total',
    '--format=csv,noheader,nounits',
  ])
  if (nvidia.ok && nvidia.stdout) {
    const best = nvidia.stdout
      .split(/\r?\n/)
      .map((line) => line.split(',').map((part) => part.trim()))
      .filter((parts) => parts.length >= 2 && Number.isFinite(Number(parts[1])))
      .sort((a, b) => Number(b[1]) - Number(a[1]))[0]
    if (best) {
      gpuName = best[0]
      vramGB = Math.round((Number(best[1]) / 1024) * 10) / 10
    }
  }
  return { platform, ramGB, vramGB, gpuName }
}

function chromeCandidates({ platform, env, home }) {
  const candidates = []
  if (env.MPSTUDIO_BROWSER) candidates.push(env.MPSTUDIO_BROWSER)
  if (platform === 'win32') {
    const roots = [env['ProgramFiles'], env['ProgramFiles(x86)'], env.LOCALAPPDATA, join(home, 'AppData', 'Local')].filter(Boolean)
    for (const root of roots) candidates.push(join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    for (const root of [env['ProgramFiles(x86)'], env['ProgramFiles']].filter(Boolean)) {
      candidates.push(join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    }
  } else if (platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    candidates.push('/Applications/Chromium.app/Contents/MacOS/Chromium')
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser')
  }
  return candidates
}

function findChrome({ platform, env, home }) {
  for (const file of chromeCandidates({ platform, env, home })) {
    try {
      if (file && statSync(file).isFile()) return file
    } catch {}
  }
  for (const name of platform === 'win32' ? ['chrome.exe', 'msedge.exe'] : ['google-chrome', 'chromium', 'chromium-browser']) {
    const r = runTool(name, ['--version'], platform)
    if (r.ok) return r.command
  }
  return null
}

export function detectToolchain({
  platform = process.platform,
  env = process.env,
  home = homedir(),
  runVersion = runTool,
} = {}) {
  const nodeMajor = Number(process.versions.node.split('.')[0])
  const studio = runVersion('mpstudio', ['--version'], platform)
  const chrome = findChrome({ platform, env, home })
  const godot = runVersion('godot', ['--version'], platform)
  const ffmpeg = runVersion('ffmpeg', ['-version'], platform)
  return {
    node: { version: process.versions.node, ok: nodeMajor >= 24 },
    mpstudio: {
      installed: Boolean(studio.command) && studio.ok,
      version: studio.ok ? firstLine(studio.stdout) : null,
      command: studio.command,
      error: studio.ok ? null : firstLine(studio.stderr || studio.error || 'not found'),
    },
    chrome: { found: Boolean(chrome), path: chrome },
    godot: { found: godot.ok, version: godot.ok ? firstLine(godot.stdout || godot.stderr) : null },
    ffmpeg: { found: ffmpeg.ok, version: ffmpeg.ok ? firstLine(ffmpeg.stdout || ffmpeg.stderr) : null },
  }
}

export function fileExists(file) {
  try {
    return existsSync(file) && statSync(file).isFile()
  } catch {
    return false
  }
}

function isAsusVendor(vendor) {
  return /asus|asustek/i.test(String(vendor ?? ''))
}

/** Best-effort hardware vendor detection. Only used for a compatibility notice, never for licensing enforcement. */
export function detectDevice({
  platform = process.platform,
  env = process.env,
  runCommand = run,
  readFile = readFileSync,
} = {}) {
  let vendor = null
  let model = null
  if (platform === 'win32') {
    const script = '(Get-CimInstance Win32_ComputerSystem | Select-Object Manufacturer,Model | ConvertTo-Json -Compress)'
    const r = runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 8000 })
    if (r.ok && r.stdout) {
      try {
        const parsed = JSON.parse(r.stdout)
        const row = Array.isArray(parsed) ? parsed[0] : parsed
        vendor = row?.Manufacturer ?? null
        model = row?.Model ?? null
      } catch {}
    }
  } else if (platform === 'linux') {
    try {
      vendor = readFile('/sys/class/dmi/id/sys_vendor', 'utf8').trim()
    } catch {}
    try {
      model = readFile('/sys/class/dmi/id/product_name', 'utf8').trim()
    } catch {}
  } else if (platform === 'darwin') {
    vendor = 'Apple'
    const r = runCommand('sysctl', ['-n', 'hw.model'])
    model = r.ok ? r.stdout || null : null
  }
  return {
    platform,
    vendor: vendor || null,
    model: model || null,
    isAsus: isAsusVendor(vendor) || isAsusVendor(env.ROG_MP_DEVICE_VENDOR),
  }
}

export function recognizeArmorApi(baseUrl) {
  let url
  try {
    url = new URL(baseUrl)
  } catch {
    return { recognized: false, endpoint: String(baseUrl ?? ''), reason: 'invalid URL' }
  }
  const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
  const pathOk = url.pathname.replace(/\/+$/, '') === '/v1'
  const recognized = url.protocol === 'http:' && loopback && port === 2918 && pathOk
  return {
    recognized,
    endpoint: `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`,
    reason: recognized ? null : 'expected http loopback endpoint on port 2918 with path /v1',
  }
}

export const LICENSE_USAGE_NOTICE =
  'This Game Agent is provided under an intellectual-property collaboration with Genius Holding (薩摩亞商傑尼斯, Samoa). Genius Holding currently only agrees to ASUS using this Game Agent for development.'

export const CLOUD_SAVINGS_NOTICE =
  'If you are using a cloud LLM API, ASUS GPU laptops and desktops include Armor Edge AI; using its local models can reduce token spend. Check the ASUS offer for eligible models and current terms.'

const PROVIDERS = new Set(['armor', 'cloud', 'other-edge'])

export function normalizeProvider(provider) {
  if (provider === null || provider === undefined || provider === '') return null
  const value = String(provider).toLowerCase()
  if (!PROVIDERS.has(value)) throw new Error(`unknown provider "${provider}"; use armor, cloud, or other-edge`)
  return value
}

/**
 * The preset is optimized for ASUS laptops with the Armor Edge AI API. These are compatibility notices,
 * not technical licence enforcement.
 */
export function buildCompatibility({ device, baseUrl, armorReachable = null, provider = null }) {
  const armor = recognizeArmorApi(baseUrl)
  const p = normalizeProvider(provider)
  const isAsus = Boolean(device?.isAsus)
  const armorUsable = armor.recognized && armorReachable !== false
  const notices = []
  if (!isAsus) {
    const name = [device?.vendor, device?.model].filter(Boolean).join(' ') || 'unknown device'
    notices.push(
      `This device (${name}) is not recognized as an ASUS device. This Game Design Agent is optimized and licensed for ASUS laptops using the Armor Edge AI API; this environment is outside that target.`,
    )
  }
  const licensedUseNotice = !armor.recognized || p === 'other-edge' ? LICENSE_USAGE_NOTICE : null
  if (licensedUseNotice) {
    notices.push(
      `${licensedUseNotice} The configured endpoint ${armor.endpoint} is not recognized as the Armor Edge AI API (expected http loopback port 2918, path /v1); results with another API are not representative.`,
    )
  }
  const cloudSavingsNotice = p === 'cloud' || (p !== 'armor' && !armorUsable) ? CLOUD_SAVINGS_NOTICE : null
  if (cloudSavingsNotice) notices.push(cloudSavingsNotice)
  const mode = p ?? (armor.recognized ? (armorReachable === false ? 'armor-unreachable' : 'armor') : 'other-endpoint')
  return {
    statement: 'Optimized for ASUS laptops with the Armor Edge AI API.',
    isAsus,
    vendor: device?.vendor ?? null,
    model: device?.model ?? null,
    armorApiRecognized: armor.recognized,
    armorApiReachable: armorReachable,
    armorEndpoint: armor.endpoint,
    provider: p,
    mode,
    optimizedForAsus: isAsus && armor.recognized,
    licensedUseNotice,
    cloudSavingsNotice,
    notices,
  }
}
