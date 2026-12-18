import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadCore } from '../src/core-assets.mjs'
import { MCP_ALLOWED_TOOLS, MCP_DISABLED_TOOLS, PACKAGE_ROOT, UPSTREAM } from '../src/constants.mjs'

test('upstream pin is consistent across manifest, entry skill, preflight, and docs', () => {
  const skill = loadCore().skillText
  assert.match(skill, new RegExp(`--skills-version ${UPSTREAM.skillsVersion.replaceAll('.', '\\.')}`))
  assert.match(skill, /mpstudio skill motionpad-game/)
  assert.match(skill, /waiting-for-person/)
  for (const file of ['README.md', 'docs/architecture.md', 'docs/evaluation.md', 'UPSTREAM.json']) {
    assert.ok(existsSync(join(PACKAGE_ROOT, file)), `${file} exists`)
  }
  const upstream = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'UPSTREAM.json'), 'utf8'))
  assert.equal(upstream.version, UPSTREAM.version)
  assert.equal(upstream.skillsVersion, UPSTREAM.skillsVersion)
})

test('persona and skill contain the protocol rules and no secret-like values', () => {
  const core = loadCore()
  const text = `${core.persona}\n${core.skillText}`
  assert.match(text, /waiting-for-person/)
  assert.match(text, /cell 5/)
  assert.match(text, /computer pass is not a phone pass/i)
  assert.match(text, /optimized for ASUS laptops using the Armor Edge AI API/i)
  assert.match(text, /Genius Holding/)
  assert.match(text, /薩摩亞商傑尼斯/)
  assert.match(text, /currently only agrees to ASUS using this Game Agent for development/)
  assert.match(text, /Qwen 4 35B-A3B/)
  assert.match(text, /Qwen 3\.8 27B/)
  assert.match(text, /Qwen 3\.6 35B-A3B/)
  assert.doesNotMatch(text, /Qwen 3\.5 35B-A3B/)
  assert.match(text, /status-update\.md/)
  assert.match(text, /cloud LLM API/)
  assert.doesNotMatch(text, /armor_sk_[A-Za-z0-9]{8,}/)
  assert.doesNotMatch(text, /[A-Za-z]:\\Users\\/)
})

test('proprietary licence and IP collaboration notice is present and packaged', () => {
  const license = readFileSync(join(PACKAGE_ROOT, 'LICENSE.md'), 'utf8')
  assert.match(license, /Genius Holding/)
  assert.match(license, /薩摩亞商傑尼斯/)
  assert.match(license, /currently only agrees to ASUS using this Game Agent for development/)
  assert.match(license, /Armor EdgeAI/)
  const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.license, 'SEE LICENSE IN LICENSE.md')
  assert.equal(pkg.private, true)
  assert.ok(pkg.files.includes('LICENSE.md'))
  const readme = readFileSync(join(PACKAGE_ROOT, 'README.md'), 'utf8')
  assert.match(readme, /Genius Holding/)
  assert.match(readme, /薩摩亞商傑尼斯/)
  assert.match(readme, /目前僅同意 ASUS 使用本 Game Agent 進行開發/)
  assert.match(readme, /Armor Edge AI/)
  assert.match(readme, /非 ASUS|not recognized as an ASUS/)
  assert.match(readme, /status-update\.md/)
  assert.match(readme, /Qwen 3\.8 27B/)
  assert.match(readme, /cloud LLM API/)
})

test('MCP allowlist and disable list are disjoint and cover the eight tools', () => {
  assert.equal(MCP_ALLOWED_TOOLS.length, 8)
  const overlap = MCP_ALLOWED_TOOLS.filter((tool) => MCP_DISABLED_TOOLS.includes(tool))
  assert.deepEqual(overlap, [])
  assert.ok(MCP_DISABLED_TOOLS.includes('key_backup'))
  assert.ok(MCP_DISABLED_TOOLS.includes('pair'))
  assert.ok(MCP_DISABLED_TOOLS.includes('dashboard'))
})

test('core commands are present and name the upstream skills they need', () => {
  const { commands } = loadCore()
  assert.deepEqual(commands.map((c) => c.name).sort(), ['rog-check', 'rog-export', 'rog-ideas', 'rog-resume', 'rog-start'])
  const byName = Object.fromEntries(commands.map((c) => [c.name, c.body]))
  assert.match(byName['rog-check'], /playtest-and-check/)
  assert.match(byName['rog-export'], /export-game/)
  assert.match(byName['rog-start'], /motionpad-game/)
  assert.match(byName['rog-resume'], /rog-mp brief/)
  assert.match(byName['rog-ideas'], /starter plans/i)
})

test('MotionPad ecosystem, Plaza, Play app, and QR road map are present with conservative wording', () => {
  const text = `${loadCore().persona}\n${loadCore().skillText}\n${readFileSync(join(PACKAGE_ROOT, 'README.md'), 'utf8')}`
  assert.match(text, /https:\/\/motionpad\.genius-gh\.com\//)
  assert.match(text, /https:\/\/motionpad-plaza\.genius-gh\.com\//)
  assert.match(text, /MotionPad's Play app/)
  assert.match(text, /依遊戲與 App 版本支援|Depends on game and app-version support|depends on game and app-version support/)
  assert.match(text, /QR code × Armor Edge AI/)
  assert.match(text, /planned|Roadmap|roadmap|規劃/)
  assert.doesNotMatch(text, /自動上傳到 MotionPad Plaza|agent uploads the package/i)
  assert.ok(existsSync(join(PACKAGE_ROOT, 'tools', 'build-release.mjs')))
  assert.ok(existsSync(join(PACKAGE_ROOT, 'src', 'hosts', 'claude.mjs')))
})

test('eval cases are unique, named, and include expected outcomes', () => {
  const cases = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'evals', 'cases.json'), 'utf8')).cases
  assert.ok(cases.length >= 6)
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length)
  for (const item of cases) {
    assert.ok(item.prompt.length > 20)
    assert.ok(item.expected && typeof item.expected === 'object')
  }
  const ids = cases.map((c) => c.id)
  assert.ok(ids.includes('two-player-pairs4'))
  assert.ok(ids.includes('export-protocol'))
})
