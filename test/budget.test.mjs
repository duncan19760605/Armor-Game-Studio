import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildBrief } from '../src/brief.mjs'
import { TOKEN_LIMITS, buildBudget, estimateTokens, fixedTextTokens } from '../src/budget.mjs'
import { writeContextState } from '../src/context-plan.mjs'

test('estimateTokens counts CJK characters one each and Latin text at about 3.5 characters', () => {
  assert.equal(estimateTokens(''), 0)
  assert.equal(estimateTokens('abcdefg'), 2)
  assert.equal(estimateTokens('雙人合作'), 4)
})

test('persona and entry skill stay under the token limits that keep a 32K context usable', () => {
  const tokens = fixedTextTokens()
  assert.ok(tokens.persona <= TOKEN_LIMITS.persona, `persona ${tokens.persona} > ${TOKEN_LIMITS.persona}`)
  assert.ok(tokens.skill <= TOKEN_LIMITS.skill, `skill ${tokens.skill} > ${TOKEN_LIMITS.skill}`)
  // Together they must leave most of a 32K plan's compaction threshold (25600) for real work.
  assert.ok(tokens.total < 25600 * 0.2)
})

test('budget reports remaining tokens against the context plan, and brief carries the same estimate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rog-budget-'))
  try {
    const empty = buildBudget(dir)
    assert.equal(empty.remainingBeforeCompact, null)
    assert.match(empty.next[0], /context set --detected/)
    writeContextState(dir, { contextTokens: 32768, profile: 'edge-32g-12g' })
    const budget = buildBudget(dir)
    assert.equal(budget.estimated, true)
    assert.equal(budget.compactAtTokens, 25600)
    assert.equal(budget.remainingBeforeCompact, 25600 - budget.fixed.total)
    const brief = buildBrief(dir)
    assert.equal(brief.budget.fixedAgentTextTokens, budget.fixed.total)
    assert.equal(brief.budget.remainingBeforeCompact, budget.remainingBeforeCompact)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
