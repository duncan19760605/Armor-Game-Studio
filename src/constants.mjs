import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const PACKAGE_NAME = 'asus-rog-motionpad-agent'
export const UPSTREAM = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'UPSTREAM.json'), 'utf8'))
export const DEFAULT_BASE_URL = 'http://127.0.0.1:2918/v1'
export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:2919/v1'
export const DEFAULT_API_KEY_ENV = 'ROG_ARMOR_API_KEY'
export const DEFAULT_API_KEY = 'local'
export const PRESET_DIR_NAME = '.rog-motionpad'
export const PLACEHOLDER_MODEL = 'REPLACE_WITH_ARMOR_MODEL_ID'

// MCP is optional and kept deliberately small. These are the only Studio MCP tools the preset exposes.
export const MCP_ALLOWED_TOOLS = Object.freeze([
  'create',
  'build',
  'preview',
  'playtest',
  'check',
  'status',
  'export',
  'handoff_status',
])

export const MCP_DISABLED_TOOLS = Object.freeze([
  'review',
  'perf_report',
  'doctor',
  'upgrade',
  'tags',
  'listing',
  'history',
  'export_many',
  'pair',
  'dashboard',
  'keygen',
  'key_show',
  'key_protect',
  'key_unprotect',
  'key_backup',
  'key_restore',
  'key_replace',
  'init',
  'skill',
])
