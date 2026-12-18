import { readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { CONTEXT_PROMPT, buildContextPlan } from './context-plan.mjs'
import { atomicWrite, firstLine, isFile, readJson, readTextIfExists } from './util.mjs'

export const STATUS_FILE = 'status-update.md'
const BEGIN = '<!-- rog-motionpad:status:begin (managed by rog-mp status-update; edit outside) -->'
const END = '<!-- rog-motionpad:status:end -->'

const AGENT_TEMPLATE = `## Session update (agent-maintained)

_Update this section before compaction and at the end of a session, then run \`rog-mp status-update .\`._

### Completed this session

- ...

### Decisions to keep

- ...

### Next step

- ...

### Open questions

- ...

### Files changed

- ...
`

function managedLines({ brief, contextState, probe }) {
  const lines = []
  lines.push(`Updated: ${new Date().toISOString()}`)
  lines.push(`Project: ${brief.projectDir}`)
  const model = contextState?.modelId ?? probe?.model ?? 'unknown'
  lines.push(`Model: ${model}`)
  lines.push(`Profile: ${contextState?.profileId ?? 'not set'}`)
  if (contextState) {
    const plan = buildContextPlan(contextState.contextTokens)
    lines.push(
      `Context: ${contextState.contextTokens} tokens (${contextState.confirmed ? 'confirmed' : 'unconfirmed'}, source: ${contextState.source ?? 'unknown'}, updated: ${contextState.updatedAt ?? 'unknown'})`,
    )
    lines.push(`Compact at: ${plan.compactAtTokens} tokens; task slice target: ${plan.taskSliceTokens} tokens; reserve: ${plan.reserveTokens} tokens`)
  } else {
    lines.push('Context: not confirmed')
    lines.push(`Context question: ${CONTEXT_PROMPT}`)
  }
  if (probe) {
    const speed = probe.measured?.tokensPerSecond
    lines.push(
      `Probe: ${probe.ready ? 'ready' : 'not ready'}; design review: ${probe.designReviewReady ? 'ready' : 'not ready'}; verified context: ${probe.verifiedContext ?? 'unknown'}${speed != null ? `; ${speed} tok/s` : ''}`,
    )
  } else {
    lines.push('Probe: no probe report found in this project')
  }
  lines.push(`Project state: ${brief.state}`)
  if (brief.game?.exists && brief.game.valid) {
    const layouts = brief.game.layouts?.length ? `; layouts: ${brief.game.layouts.join(', ')}` : ''
    lines.push(`Game: ${brief.game.title ?? '(untitled)'} (${brief.game.id ?? 'no id'}) ${brief.game.version ?? ''}${brief.game.kit ? `; kit: ${brief.game.kit}` : ''}${layouts}`)
  } else {
    lines.push('Game: no valid game.json yet')
  }
  lines.push(
    `Notes: CONCEPT.md ${brief.notes.concept ? 'yes' : 'no'}; DESIGN-CHOICES.md ${brief.notes.designChoices ? 'yes' : 'no'}; listing.json ${brief.notes.listing ? 'yes' : 'no'}`,
  )
  if (brief.check) {
    if (brief.check.error) lines.push(`Last check: unreadable (${brief.check.error})`)
    else {
      lines.push(`Last check: ${brief.check.ok ? 'PASS' : 'FAIL'} (${brief.check.errorCount} error(s), ${brief.check.warningCount} warning(s)) at ${brief.check.at}`)
      for (const finding of brief.check.top ?? []) lines.push(`  - [${finding.severity}] ${finding.code}: ${finding.message}`)
    }
  } else {
    lines.push('Last check: none')
  }
  if (brief.screenshots?.length) lines.push(`Screenshots: ${brief.screenshots.join(', ')}`)
  if (brief.packages?.length) lines.push(`Packages: ${brief.packages.join(', ')}`)
  if (brief.next?.length) {
    lines.push('Next:')
    for (const item of brief.next.slice(0, 5)) lines.push(`  - ${item}`)
  }
  return lines
}

export function renderManagedBlock(facts) {
  return [BEGIN, ...managedLines(facts), END].join('\n')
}

export function readProbeReport(projectDir) {
  const file = join(resolve(projectDir), '.rog-motionpad', 'probe.json')
  if (!isFile(file)) return null
  try {
    return readJson(file)
  } catch {
    return { ready: false, designReviewReady: false, error: 'probe.json is not valid JSON' }
  }
}

export function updateStatusFile(projectDir, { brief, contextState, probe = readProbeReport(projectDir) } = {}) {
  const dir = resolve(projectDir)
  const file = join(dir, STATUS_FILE)
  const block = renderManagedBlock({ brief, contextState, probe })
  const existing = readTextIfExists(file)
  let content
  let created = false
  if (existing === null) {
    created = true
    content = `# Status update\n\n${block}\n\n${AGENT_TEMPLATE}`
  } else {
    const begin = existing.indexOf(BEGIN)
    const end = existing.indexOf(END)
    if (begin !== -1 && end !== -1 && end > begin) {
      content = existing.slice(0, begin) + block + existing.slice(end + END.length)
    } else {
      content = `${block}\n\n${existing}`
    }
  }
  const changed = existing !== content
  if (changed) atomicWrite(file, content)
  return { path: file, file, created, changed, managed: block }
}

export function statusUpdateInfo(projectDir, brief = null) {
  const dir = resolve(projectDir)
  const file = join(dir, STATUS_FILE)
  if (!isFile(file)) return { exists: false, path: file, stale: false }
  let mtimeMs = 0
  try {
    mtimeMs = statSync(file).mtimeMs
  } catch {}
  const text = readTextIfExists(file) ?? ''
  const updated = /^Updated:\s*(.+)$/m.exec(text)?.[1] ?? null
  let stale = false
  if (brief?.check?.reportFile && isFile(brief.check.reportFile)) {
    try {
      stale = statSync(brief.check.reportFile).mtimeMs > mtimeMs
    } catch {}
  }
  if (brief?.contextConfigured === false) stale = true
  return { exists: true, path: file, updated, stale, firstLine: firstLine(text.replaceAll(/<!--.*?-->/gs, '')) }
}
