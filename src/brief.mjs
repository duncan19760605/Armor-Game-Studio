import { readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fixedTextTokens } from './budget.mjs'
import { contextSummary, readContextState } from './context-plan.mjs'
import { statusUpdateInfo } from './status-update.mjs'
import { firstLine, isDir, isFile, readJson, readTextIfExists } from './util.mjs'

function safeStat(file) {
  try {
    return statSync(file)
  } catch {
    return null
  }
}

function readCheck(projectDir) {
  const reportFile = join(projectDir, '.mpstudio', 'check', 'report.json')
  if (!isFile(reportFile)) return null
  let report
  try {
    report = readJson(reportFile)
  } catch (error) {
    return { ok: false, error: `report.json is not valid JSON: ${firstLine(error.message)}`, reportFile }
  }
  const findings = Array.isArray(report.findings) ? report.findings : []
  const errors = findings.filter((f) => f.severity === 'error')
  const warnings = findings.filter((f) => f.severity === 'warning')
  const top = [...errors, ...warnings].slice(0, 6).map((f) => ({
    severity: f.severity,
    code: f.code,
    message: firstLine(f.message ?? f.detail ?? '', 180),
  }))
  return {
    ok: report.ok === true,
    reportFile,
    at: new Date(safeStat(reportFile)?.mtimeMs ?? Date.now()).toISOString(),
    errorCount: errors.length,
    warningCount: warnings.length,
    top,
    hasSessionAudio: Boolean(report.audio),
  }
}

function listScreenshots(projectDir) {
  const dir = join(projectDir, '.mpstudio', 'check')
  if (!isDir(dir)) return []
  try {
    return readdirSync(dir)
      .filter((name) => /^screenshot.*\.png$/i.test(name))
      .sort()
      .slice(0, 12)
  } catch {
    return []
  }
}

function listPackages(projectDir) {
  try {
    return readdirSync(projectDir)
      .filter((name) => name.toLowerCase().endsWith('.mpsg'))
      .sort()
  } catch {
    return []
  }
}

function readGame(projectDir) {
  const file = join(projectDir, 'game.json')
  if (!isFile(file)) return { exists: false, valid: false }
  try {
    const game = readJson(file)
    const layouts = Object.keys(game?.pad?.layouts ?? game?.pad ?? {}).filter((key) => key !== 'checkin' && key !== 'players')
    return {
      exists: true,
      valid: true,
      id: game.id ?? null,
      title: game.title ?? null,
      version: game.version ?? null,
      kit: game?.studio?.kit ?? null,
      languages: Array.isArray(game.languages) ? game.languages : [],
      tags: Array.isArray(game.tags) ? game.tags : [],
      layouts,
    }
  } catch (error) {
    return { exists: true, valid: false, error: firstLine(error.message) }
  }
}

export function buildBrief(inputDir = '.') {
  const projectDir = resolve(inputDir)
  const notes = {
    concept: isFile(join(projectDir, 'CONCEPT.md')),
    designChoices: isFile(join(projectDir, 'DESIGN-CHOICES.md')),
    listing: isFile(join(projectDir, 'listing.json')),
  }
  const game = readGame(projectDir)
  const check = readCheck(projectDir)
  const screenshots = listScreenshots(projectDir)
  const packages = listPackages(projectDir)
  const contextState = readContextState(projectDir)
  const context = contextSummary(contextState)

  let state = 'new'
  const next = []
  if (!game.exists) {
    state = notes.concept ? 'concept-only' : 'new'
    if (state === 'new') {
      next.push('New session onboarding: ask whether the person already has an idea or wants three starter game plans; then ask at most three questions, write a three-line concept, and follow `mpstudio skill motionpad-game` (short path).')
      next.push('Read `mpstudio skill motionpad-game`, then `mpstudio create <dir> --kit webgl-2d`; after the first prototype, write CONCEPT.md and DESIGN-CHOICES.md.')
    } else {
      next.push('Scaffold the game with `mpstudio create <dir> --kit webgl-2d`, then build the first playable loop.')
    }
  } else if (!game.valid) {
    state = 'invalid-game-json'
    next.push('Fix game.json so it parses as JSON before running any Studio tool.')
  } else if (!notes.concept || !notes.designChoices) {
    state = 'needs-notes'
    next.push('Write or refresh CONCEPT.md and DESIGN-CHOICES.md from the concept and the implemented techniques before calling the game ready.')
    if (!check) next.push('Run `mpstudio playtest .` and open the saved screenshot.')
  } else if (!check) {
    state = 'needs-check'
    next.push('Run `mpstudio playtest .`, inspect the screenshot, then run `mpstudio check . --json` and fix findings from the top.')
  } else if (!check.ok) {
    state = 'check-failed'
    next.push('Read `mpstudio skill playtest-and-check`, fix the top finding, then rerun `mpstudio check . --json`.')
  } else {
    state = 'check-passed'
    if (Array.isArray(game.tags) && game.tags.length === 0) next.push('Choose up to 6 tags from `mpstudio tags` and set them in game.json.')
    if (!notes.listing) next.push('Run `mpstudio listing` in the project folder and fill listing.json with the person.')
    if (screenshots.length === 0) next.push('Capture and inspect title, play, and result screenshots with `mpstudio playtest . --shots <file>`.')
    next.push('If the person wants to export, follow `mpstudio skill export-game`; a real mat and a phone are still unverified.')
  }

  if (!context.configured) {
    next.push('Record the Armor EdgeAI context: `rog-mp context set --detected --project .` when the server reports it, otherwise ask the person and run `rog-mp context set <tokens> --project .` (or `--unconfirmed` if they do not know).')
  }
  next.push('Before compaction or ending the session, update the Session update section of status-update.md and run `rog-mp status-update .`.')

  const partial = { projectDir, state, game, notes, check, screenshots, packages, contextConfigured: context.configured }
  const statusUpdate = statusUpdateInfo(projectDir, partial)
  if (statusUpdate.exists && statusUpdate.stale) {
    next.push('status-update.md is older than the last check or context change; refresh it with `rog-mp status-update .` after updating the session notes.')
  }
  const fixedTokens = fixedTextTokens().total
  const budget = {
    estimated: true,
    fixedAgentTextTokens: fixedTokens,
    remainingBeforeCompact: context.plan ? Math.max(0, context.plan.compactAtTokens - fixedTokens) : null,
  }
  return {
    ...partial,
    context,
    budget,
    statusUpdate,
    next,
  }
}

export function formatBrief(brief) {
  const lines = []
  lines.push(`ROG MotionPad brief: ${brief.state}`)
  lines.push(`project: ${brief.projectDir}`)
  if (brief.game.exists && brief.game.valid) {
    const layoutText = brief.game.layouts.length > 0 ? `; layouts: ${brief.game.layouts.join(', ')}` : ''
    lines.push(`game: ${brief.game.title ?? '(untitled)'} (${brief.game.id ?? 'no id'}) ${brief.game.version ?? ''}${brief.game.kit ? `; kit: ${brief.game.kit}` : ''}${layoutText}`)
    lines.push(`tags: ${brief.game.tags.length > 0 ? brief.game.tags.join(', ') : 'none'}`)
  } else if (brief.game.exists && !brief.game.valid) {
    lines.push(`game.json: invalid (${brief.game.error})`)
  } else {
    lines.push('game: no game.json in this folder yet')
  }
  lines.push(`notes: CONCEPT.md ${brief.notes.concept ? 'yes' : 'no'}; DESIGN-CHOICES.md ${brief.notes.designChoices ? 'yes' : 'no'}; listing.json ${brief.notes.listing ? 'yes' : 'no'}`)
  if (brief.check) {
    if (brief.check.error) lines.push(`last check: unreadable (${brief.check.error})`)
    else lines.push(`last check: ${brief.check.ok ? 'PASS' : 'FAIL'} (${brief.check.errorCount} error(s), ${brief.check.warningCount} warning(s)) at ${brief.check.at}`)
    for (const finding of brief.check.top ?? []) lines.push(`  [${finding.severity}] ${finding.code}: ${finding.message}`)
  } else {
    lines.push('last check: none')
  }
  if (brief.context?.configured) {
    const plan = brief.context.plan
    lines.push(`context: ${brief.context.contextTokens} tokens (${brief.context.confirmed ? 'confirmed' : 'unconfirmed'}); compact at ${plan.compactAtTokens}; task slice target ${plan.taskSliceTokens}`)
    if (brief.budget) lines.push(`budget (estimated): fixed agent text ~${brief.budget.fixedAgentTextTokens} tokens; ~${brief.budget.remainingBeforeCompact} left before compaction`)
  } else {
    lines.push('context: not confirmed (run `rog-mp context set --detected --project .`, or ask the person and run `rog-mp context set <tokens> --project .`)')
  }
  lines.push(`status-update.md: ${brief.statusUpdate?.exists ? `${brief.statusUpdate.stale ? 'stale' : 'present'}` : 'missing'}`)
  if (brief.screenshots.length > 0) lines.push(`screenshots: ${brief.screenshots.join(', ')}`)
  if (brief.packages.length > 0) lines.push(`packages: ${brief.packages.join(', ')}`)
  if (brief.next.length > 0) {
    lines.push('next:')
    for (const item of brief.next) lines.push(`  - ${item}`)
  }
  return lines.join('\n')
}
