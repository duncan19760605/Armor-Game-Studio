import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const BIN = join(ROOT, 'bin', 'rog-mp.mjs')

function cli(args, opts = {}) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', ...opts })
}

test('--version and hosts work', () => {
  const version = cli(['--version'])
  assert.equal(version.status, 0)
  assert.equal(version.stdout.trim(), '0.4.0')
  const hosts = cli(['hosts', '--json'])
  assert.equal(hosts.status, 0)
  assert.deepEqual(JSON.parse(hosts.stdout).map((h) => h.id), ['opencode', 'codex', 'claude', 'dsh', 'hermes', 'pi'])
})

test('brief --json works on an empty project folder', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rog-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const r = cli(['brief', dir, '--json'])
  assert.equal(r.status, 0)
  const brief = JSON.parse(r.stdout)
  assert.equal(brief.state, 'new')
  assert.ok(Array.isArray(brief.next))
})

test('install dry run via CLI writes nothing', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rog-cli-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  const project = join(root, 'project')
  const mk = spawnSync(process.execPath, ['-e', `require('node:fs').mkdirSync(${JSON.stringify(home)}, { recursive: true }); require('node:fs').mkdirSync(${JSON.stringify(project)}, { recursive: true })`])
  assert.equal(mk.status, 0)
  const r = cli(['install', '--host', 'pi', '--home', home, '--project', project, '--model', 'qwen-cli-test', '--json'])
  assert.equal(r.status, 0, r.stderr)
  const result = JSON.parse(r.stdout)
  assert.equal(result.applied, false)
  assert.equal(result.modelId, 'qwen-cli-test')
  assert.ok(result.actions.length > 0)
})

test('unknown host returns exit code 2 and a JSON error with --json', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rog-cli-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const r = cli(['install', '--host', 'nope', '--home', root, '--project', root, '--model', 'x', '--json'])
  assert.equal(r.status, 2)
  const body = JSON.parse(r.stdout)
  assert.equal(body.ok, false)
  assert.match(body.error, /unknown host/)
})

test('rollback without a manifest fails cleanly', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rog-cli-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const r = cli(['rollback', '--host', 'pi', '--home', root])
  assert.equal(r.status, 2)
  assert.match(r.stderr, /no install manifest/)
})

test('context show/set and status-update work through the CLI', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rog-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const show = cli(['context', 'show', '--project', dir, '--json'])
  assert.equal(show.status, 0, show.stderr)
  assert.equal(JSON.parse(show.stdout).configured, false)

  const set = cli(['context', 'set', '131072', '--project', dir, '--profile', 'workstation-128g-24g', '--model', 'qwen4-35b-a3b', '--json'])
  assert.equal(set.status, 0, set.stderr)
  const result = JSON.parse(set.stdout)
  assert.equal(result.contextTokens, 131072)
  assert.equal(result.confirmed, true)
  assert.equal(result.plan.compactAtTokens, 102400)
  assert.ok(result.statusUpdate.path.endsWith('status-update.md'))

  const refresh = cli(['status-update', dir, '--json'])
  assert.equal(refresh.status, 0, refresh.stderr)
  const refreshed = JSON.parse(refresh.stdout)
  assert.equal(refreshed.created, false)
  assert.equal(typeof refreshed.path, 'string')

  const unconfirmed = cli(['context', 'set', '32768', '--project', dir, '--profile', 'edge-32g-12g', '--unconfirmed', '--json'])
  assert.equal(unconfirmed.status, 0, unconfirmed.stderr)
  assert.equal(JSON.parse(unconfirmed.stdout).confirmed, false)
})

test('help shows the ASUS target, model list, and Genius Holding licence scope', () => {
  const r = cli(['--help'])
  assert.equal(r.status, 0)
  assert.match(r.stdout, /Qwen 4 35B-A3B, Qwen 3\.8 27B, Qwen 3\.6 35B-A3B/)
  assert.match(r.stdout, /薩摩亞商傑尼斯/)
  assert.match(r.stdout, /currently only agrees to ASUS using this Game Agent for development/)
  assert.match(r.stdout, /rog-mp context set/)
})
