import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildBrief, formatBrief } from '../src/brief.mjs'
import { writeContextState } from '../src/context-plan.mjs'
import { STATUS_FILE, updateStatusFile } from '../src/status-update.mjs'

function tempProject(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rog-status-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeProject(dir) {
  writeFileSync(join(dir, 'game.json'), JSON.stringify({ id: 'demo', title: 'Demo', version: '0.1.0', studio: { kit: 'webgl-2d' } }))
  writeFileSync(join(dir, 'CONCEPT.md'), '# Concept\n')
  writeFileSync(join(dir, 'DESIGN-CHOICES.md'), '# Choices\n')
  mkdirSync(join(dir, '.mpstudio', 'check'), { recursive: true })
  writeFileSync(join(dir, '.mpstudio', 'check', 'report.json'), JSON.stringify({ ok: true, findings: [] }))
}

test('creates status-update.md with managed facts and agent template, including the 100K plan', (t) => {
  const dir = tempProject(t)
  makeProject(dir)
  const contextState = writeContextState(dir, { contextTokens: 131072, profile: 'workstation-128g-24g', confirmed: true, source: 'person', modelId: 'qwen4-35b-a3b' })
  const brief = buildBrief(dir)
  const result = updateStatusFile(dir, { brief, contextState })
  assert.equal(result.created, true)
  assert.equal(result.changed, true)
  assert.ok(existsSync(join(dir, STATUS_FILE)))
  const text = readFileSync(join(dir, STATUS_FILE), 'utf8')
  assert.match(text, /rog-motionpad:status:begin/)
  assert.match(text, /Model: qwen4-35b-a3b/)
  assert.match(text, /Context: 131072 tokens \(confirmed, source: person/)
  assert.match(text, /Compact at: 102400 tokens; task slice target: 51200 tokens; reserve: 28672 tokens/)
  assert.match(text, /Project state: check-passed/)
  assert.match(text, /Last check: PASS/)
  assert.match(text, /## Session update \(agent-maintained\)/)
  assert.match(text, /### Completed this session/)
})

test('refreshing managed facts preserves the agent session notes and does not duplicate markers', (t) => {
  const dir = tempProject(t)
  makeProject(dir)
  const contextState = writeContextState(dir, { contextTokens: 65536, profile: 'full-64g-16g', confirmed: true, source: 'person', modelId: 'qwen3.8-27b' })
  const first = updateStatusFile(dir, { brief: buildBrief(dir), contextState })
  assert.equal(first.created, true)
  const agentNote = '- Implemented the movement loop and kept the 68 px target size.\n- Next: run playtest --shots.'
  const edited = readFileSync(join(dir, STATUS_FILE), 'utf8').replace('- ...\n\n### Decisions to keep', `${agentNote}\n\n### Decisions to keep`)
  writeFileSync(join(dir, STATUS_FILE), edited)
  const second = updateStatusFile(dir, { brief: buildBrief(dir), contextState })
  assert.equal(second.created, false)
  const text = readFileSync(join(dir, STATUS_FILE), 'utf8')
  assert.match(text, /Implemented the movement loop/)
  assert.equal(text.split('rog-motionpad:status:begin').length - 1, 1)
  assert.equal(text.split('rog-motionpad:status:end').length - 1, 1)
})

test('brief reports status-update presence and staleness after a newer check report', (t) => {
  const dir = tempProject(t)
  makeProject(dir)
  writeContextState(dir, { contextTokens: 32768, profile: 'edge-32g-12g', confirmed: true, source: 'person', modelId: 'qwen3.6-35b-a3b' })
  updateStatusFile(dir, { brief: buildBrief(dir), contextState: { contextTokens: 32768, profileId: 'edge-32g-12g', confirmed: true, source: 'person', modelId: 'qwen3.6-35b-a3b' } })
  const fresh = buildBrief(dir)
  assert.equal(fresh.statusUpdate.exists, true)
  assert.equal(fresh.statusUpdate.stale, false)
  const reportFile = join(dir, '.mpstudio', 'check', 'report.json')
  const future = new Date(Date.now() + 60_000)
  utimesSync(reportFile, future, future)
  const stale = buildBrief(dir)
  assert.equal(stale.statusUpdate.stale, true)
  assert.ok(stale.next.some((line) => /status-update\.md is older/.test(line)))
  assert.match(formatBrief(stale), /status-update\.md: stale/)
})

test('brief for a new project includes onboarding, context question, and status update next steps', (t) => {
  const dir = tempProject(t)
  const brief = buildBrief(dir)
  assert.equal(brief.state, 'new')
  assert.equal(brief.context.configured, false)
  assert.equal(brief.statusUpdate.exists, false)
  const joined = brief.next.join('\n')
  assert.match(joined, /New session onboarding/)
  assert.match(joined, /three starter game plans/)
  assert.match(joined, /rog-mp context set/)
  assert.match(joined, /rog-mp status-update/)
})
