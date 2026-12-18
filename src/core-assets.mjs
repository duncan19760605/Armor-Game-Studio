import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PACKAGE_ROOT } from './constants.mjs'

function splitFrontmatter(text) {
  if (!text.startsWith('---\n') && !text.startsWith('---\r\n')) return { frontmatter: '', body: text }
  const end = text.indexOf('\n---', 3)
  if (end === -1) return { frontmatter: '', body: text }
  const after = text.indexOf('\n', end + 4)
  return {
    frontmatter: text.slice(text.indexOf('\n') + 1, end).replace(/\r$/, ''),
    body: after === -1 ? '' : text.slice(after + 1).trimStart(),
  }
}

let cache = null

export function loadCore() {
  if (cache) return cache
  const root = join(PACKAGE_ROOT, 'core')
  const persona = readFileSync(join(root, 'persona.md'), 'utf8').trim()
  const skillText = readFileSync(join(root, 'skills', 'rog-motionpad', 'SKILL.md'), 'utf8').trim()
  const skill = splitFrontmatter(skillText)
  const commandsDir = join(root, 'commands')
  const commands = readdirSync(commandsDir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => {
      const parsed = splitFrontmatter(readFileSync(join(commandsDir, name), 'utf8').trim())
      return { name: name.slice(0, -3), frontmatter: parsed.frontmatter, description: /^description:\s*(.*)$/m.exec(parsed.frontmatter)?.[1] ?? '', body: parsed.body.trim() }
    })
  cache = { persona, skillText, skill, commands }
  return cache
}
