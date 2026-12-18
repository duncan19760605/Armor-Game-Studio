// Rough token accounting for the fixed agent text, so a local model with a small context knows how much is
// left for the actual task. Estimates only: the real tokenizer lives in the server.
import { resolve } from 'node:path'
import { contextSummary, readContextState } from './context-plan.mjs'
import { loadCore } from './core-assets.mjs'

// Upper bounds the release build enforces so the always-loaded text cannot grow unnoticed.
export const TOKEN_LIMITS = Object.freeze({ persona: 720, skill: 3600 })

const CJK = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/g

/** About 3.5 characters per token for Latin text and one token per CJK character. */
export function estimateTokens(text) {
  const value = String(text ?? '')
  const cjk = (value.match(CJK) ?? []).length
  return Math.ceil(cjk + (value.length - cjk) / 3.5)
}

export function fixedTextTokens(core = loadCore()) {
  const persona = estimateTokens(core.persona)
  const skill = estimateTokens(core.skillText)
  const commandDescriptions = core.commands.reduce((sum, command) => sum + estimateTokens(`${command.name}: ${command.description}`), 0)
  return { persona, skill, commandDescriptions, total: persona + skill + commandDescriptions }
}

export function buildBudget(projectDir = '.', { core = loadCore() } = {}) {
  const dir = resolve(projectDir)
  const fixed = fixedTextTokens(core)
  const context = contextSummary(readContextState(dir))
  const plan = context.plan
  const remaining = plan ? Math.max(0, plan.compactAtTokens - fixed.total) : null
  return {
    estimated: true,
    method: 'about 3.5 characters per token, one token per CJK character',
    projectDir: dir,
    fixed,
    limits: TOKEN_LIMITS,
    contextTokens: context.contextTokens,
    compactAtTokens: plan?.compactAtTokens ?? null,
    taskSliceTokens: plan?.taskSliceTokens ?? null,
    remainingBeforeCompact: remaining,
    notIncluded: 'the host\'s own system prompt and tool schemas; measure the total with the llama.cpp timings in rog-mp probe or the host\'s token counter',
    next: plan
      ? [`Fixed agent text uses about ${fixed.total} tokens; about ${remaining} tokens remain before compaction at ${plan.compactAtTokens}. Keep one task slice under ${plan.taskSliceTokens}.`]
      : ['No context plan yet: run `rog-mp context set --detected --project .` or `rog-mp context set <tokens> --project .` first.'],
  }
}

export function formatBudget(budget) {
  const lines = [
    `ROG MotionPad budget (estimated, ${budget.method})`,
    `fixed agent text: persona ${budget.fixed.persona} + skill ${budget.fixed.skill} + command list ${budget.fixed.commandDescriptions} = ${budget.fixed.total} tokens`,
  ]
  if (budget.compactAtTokens) {
    lines.push(`context: ${budget.contextTokens}; compact at ${budget.compactAtTokens}; remaining before compaction: ${budget.remainingBeforeCompact}; task slice target: ${budget.taskSliceTokens}`)
  }
  lines.push(`not included: ${budget.notIncluded}`)
  for (const item of budget.next) lines.push(`next: ${item}`)
  return lines.join('\n')
}
