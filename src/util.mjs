import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export class UserError extends Error {
  constructor(message, exitCode = 2) {
    super(message)
    this.name = 'UserError'
    this.exitCode = exitCode
  }
}

/** Minimal argv parser: supports --flag, --no-flag, --key value and --key=value. */
export function parseArgs(argv, booleanFlags = []) {
  const flags = new Set(booleanFlags)
  const values = {}
  const positionals = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (!arg.startsWith('--')) {
      positionals.push(arg)
      continue
    }
    let key = arg.slice(2)
    let value
    const eq = key.indexOf('=')
    if (eq !== -1) {
      value = key.slice(eq + 1)
      key = key.slice(0, eq)
    }
    if (key.startsWith('no-') && value === undefined) {
      values[key.slice(3)] = false
      continue
    }
    if (flags.has(key)) {
      if (value !== undefined) throw new UserError(`--${key} does not take a value`)
      values[key] = true
      continue
    }
    if (value === undefined) {
      value = argv[++i]
      if (value === undefined || value.startsWith('--')) throw new UserError(`--${key} needs a value`)
    }
    values[key] = value
  }
  return { values, positionals }
}

export function readJson(file, fallback = undefined) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if (fallback !== undefined && error?.code === 'ENOENT') return fallback
    throw error
  }
}

export function readTextIfExists(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

export function exists(file) {
  try {
    return existsSync(file)
  } catch {
    return false
  }
}

export function isFile(file) {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

export function isDir(file) {
  try {
    return statSync(file).isDirectory()
  } catch {
    return false
  }
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}

/** Write via a sibling temporary file so a crash cannot leave a half-written config. */
export function atomicWrite(file, content) {
  ensureDir(dirname(file))
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, content)
  renameSync(tmp, file)
}

export function expandHome(input) {
  if (!input) return input
  if (input === '~') return homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) return join(homedir(), input.slice(2))
  return input
}

export function resolvePath(input, cwd = process.cwd()) {
  return isAbsolute(input) ? input : resolve(cwd, expandHome(input))
}

export function humanTime(ms) {
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return 'unknown time'
  return d.toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z')
}

export function compactTimestamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
}

export function posix(p) {
  return p.split('\\').join('/')
}

export function firstLine(text, max = 240) {
  const line = String(text ?? '').split(/\r?\n/).find((l) => l.trim()) ?? ''
  const trimmed = line.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

export function stripUndefined(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined))
}

export function uniqueDir(dir) {
  if (!existsSync(dir)) return dir
  for (let i = 2; i < 1000; i++) {
    const candidate = `${dir}-${i}`
    if (!existsSync(candidate)) return candidate
  }
  throw new Error(`cannot find a free backup directory around ${dir}`)
}
