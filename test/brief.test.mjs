import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildBrief, formatBrief } from '../src/brief.mjs'

function tempProject(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rog-brief-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeJson(file, value) {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, JSON.stringify(value))
}

test('new folder: suggests concept and scaffold', (t) => {
  const dir = tempProject(t)
  const brief = buildBrief(dir)
  assert.equal(brief.state, 'new')
  assert.equal(brief.game.exists, false)
  assert.match(formatBrief(brief), /no game\.json/)
})

test('game with notes but no check needs a playtest', (t) => {
  const dir = tempProject(t)
  writeJson(join(dir, 'game.json'), { id: 'demo', title: 'Demo', version: '0.1.0', studio: { kit: 'webgl-2d' }, pad: { layouts: { full: {} } } })
  writeFileSync(join(dir, 'CONCEPT.md'), '# Concept\n')
  writeFileSync(join(dir, 'DESIGN-CHOICES.md'), '# Choices\n')
  const brief = buildBrief(dir)
  assert.equal(brief.state, 'needs-check')
  assert.equal(brief.game.kit, 'webgl-2d')
  assert.deepEqual(brief.game.layouts, ['full'])
  assert.ok(brief.next.some((line) => line.includes('mpstudio playtest')))
})

test('failed check reports top findings', (t) => {
  const dir = tempProject(t)
  writeJson(join(dir, 'game.json'), { id: 'demo', title: 'Demo', version: '0.1.0' })
  writeFileSync(join(dir, 'CONCEPT.md'), '# Concept\n')
  writeFileSync(join(dir, 'DESIGN-CHOICES.md'), '# Choices\n')
  writeJson(join(dir, '.mpstudio', 'check', 'report.json'), {
    ok: false,
    findings: [
      { severity: 'warning', code: 'W_TEXT_CELL_NUMBER', message: 'cell number in player text' },
      { severity: 'error', code: 'E_PAD', message: 'pad: missing layouts' },
      { severity: 'error', code: 'E_CSP_OTHER', message: 'CSP violation' },
    ],
  })
  const brief = buildBrief(dir)
  assert.equal(brief.state, 'check-failed')
  assert.equal(brief.check.errorCount, 2)
  assert.equal(brief.check.warningCount, 1)
  assert.equal(brief.check.top[0].code, 'E_PAD')
  assert.match(formatBrief(brief), /\[error\] E_PAD/)
})

test('passed check suggests tags, listing, screenshots, and export handoff', (t) => {
  const dir = tempProject(t)
  writeJson(join(dir, 'game.json'), { id: 'demo', title: 'Demo', version: '0.1.0', tags: [], languages: ['en'] })
  writeFileSync(join(dir, 'CONCEPT.md'), '# Concept\n')
  writeFileSync(join(dir, 'DESIGN-CHOICES.md'), '# Choices\n')
  writeJson(join(dir, '.mpstudio', 'check', 'report.json'), { ok: true, findings: [], audio: {} })
  mkdirSync(join(dir, '.mpstudio', 'check'), { recursive: true })
  writeFileSync(join(dir, '.mpstudio', 'check', 'screenshot.png'), 'png')
  const brief = buildBrief(dir)
  assert.equal(brief.state, 'check-passed')
  assert.deepEqual(brief.screenshots, ['screenshot.png'])
  assert.ok(brief.next.some((line) => line.includes('mpstudio tags')))
  assert.ok(brief.next.some((line) => line.includes('mpstudio listing')))
  assert.ok(brief.next.some((line) => line.includes('export-game')))
})

test('invalid game.json is reported without crashing', (t) => {
  const dir = tempProject(t)
  writeFileSync(join(dir, 'game.json'), '{ not json')
  const brief = buildBrief(dir)
  assert.equal(brief.state, 'invalid-game-json')
  assert.equal(brief.game.valid, false)
})
