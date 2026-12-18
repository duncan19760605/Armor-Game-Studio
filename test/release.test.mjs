import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version

function build(outDir) {
  return spawnSync(process.execPath, [join(ROOT, 'tools', 'build-release.mjs'), '--out', outDir], { encoding: 'utf8', cwd: ROOT, timeout: 120000 })
}

test('build-release produces the complete Release 0.4.0 tree and --check verifies it', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'rog-release-'))
  t.after(() => rmSync(out, { recursive: true, force: true }))
  const result = build(out)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Built asus-rog-motionpad-agent 0\.4\.0/)

  const required = [
    'README.md',
    'RELEASE-NOTES.md',
    'VERSION',
    'LICENSE.md',
    'Asus-Armor-Game-design.html',
    'manifest.json',
    'checksums.sha256',
    'install/Install-Asus-Rog-MotionPad.ps1',
    'install/install.sh',
    `core/asus-rog-motionpad-agent-${VERSION}.tgz`,
    `opencode/opencode-${VERSION}.zip`,
    `opencode/opencode.json`,
    `opencode/agents/rog-motionpad.md`,
    `codex/codex-${VERSION}.zip`,
    'codex/plugin/.codex-plugin/plugin.json',
    'codex/plugin/skills/rog-motionpad/SKILL.md',
    'codex/profile/rog-motionpad.config.toml',
    `claude/claude-${VERSION}.zip`,
    'claude/.claude-plugin/marketplace.json',
    'claude/plugin/.claude-plugin/plugin.json',
    'claude/plugin/skills/rog-motionpad/SKILL.md',
    'claude/plugin/commands/rog-ideas.md',
    'claude/plugin/agents/rog-motionpad.md',
    `dsh-plugin/dsh-plugin-${VERSION}.zip`,
    'dsh-plugin/package.json',
    'dsh-plugin/index.js',
    'dsh-plugin/cordis.patch.yml',
    'dsh-plugin/skills/rog-motionpad/SKILL.md',
    'dsh-plugin/settings.fragment.yaml',
    'dsh-plugin/mcp.optional.json',
    `hermes/hermes-${VERSION}.zip`,
    'hermes/SOUL.md',
    'hermes/rog-motionpad/config.fragment.yaml',
    'hermes/skills/rog-motionpad/SKILL.md',
    `pi/pi-${VERSION}.zip`,
    'pi/models.json',
    'pi/skills/rog-motionpad/SKILL.md',
  ]
  for (const rel of required) assert.ok(existsSync(join(out, ...rel.split('/'))), `missing ${rel}`)

  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))
  assert.equal(manifest.version, '0.4.0')
  assert.equal(manifest.upstreamStudio, '0.1.2')
  assert.deepEqual(manifest.hosts.map((h) => h.id), ['opencode', 'codex', 'claude', 'dsh', 'hermes', 'pi'])
  assert.ok(manifest.hosts.every((h) => h.hostVerified === false))
  assert.ok(manifest.files.length >= 45)
  assert.equal(readFileSync(join(out, 'VERSION'), 'utf8').trim(), '0.4.0')

  // Claude marketplace points to the plugin folder; plugin manifest is consistent.
  const marketplace = JSON.parse(readFileSync(join(out, 'claude', '.claude-plugin', 'marketplace.json'), 'utf8'))
  assert.equal(marketplace.plugins[0].source, './plugin')
  const claudePlugin = JSON.parse(readFileSync(join(out, 'claude', 'plugin', '.claude-plugin', 'plugin.json'), 'utf8'))
  assert.equal(claudePlugin.name, 'asus-rog-motionpad')
  assert.equal(claudePlugin.version, VERSION)
  const claudeAgent = readFileSync(join(out, 'claude', 'plugin', 'agents', 'rog-motionpad.md'), 'utf8')
  assert.match(claudeAgent, /model: inherit/)
  assert.match(claudeAgent, /ROG MotionPad Game Studio Agent/)
  const claudeReadme = readFileSync(join(out, 'claude', 'README.md'), 'utf8')
  assert.match(claudeReadme, /Claude Code manages its own model provider/)
  assert.match(claudeReadme, /does not change Claude sign-in or model settings/)

  // Codex plugin manifest.
  const codexPlugin = JSON.parse(readFileSync(join(out, 'codex', 'plugin', '.codex-plugin', 'plugin.json'), 'utf8'))
  assert.equal(codexPlugin.name, 'asus-rog-motionpad')
  assert.equal(codexPlugin.skills, './skills/')
  const codexConfig = readFileSync(join(out, 'codex', 'profile', 'rog-motionpad.config.toml'), 'utf8')
  assert.match(codexConfig, /wire_api = "responses"/)
  assert.match(codexConfig, /REPLACE_WITH_ARMOR_MODEL_ID/)

  // DSH plugin-bundle contract shape (modeled on the upstream fixture bundle).
  const dshPkg = JSON.parse(readFileSync(join(out, 'dsh-plugin', 'package.json'), 'utf8'))
  assert.equal(dshPkg.name, 'asus-rog-motionpad-bundle')
  assert.equal(dshPkg.version, VERSION)
  assert.equal(dshPkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(existsSync(join(out, 'dsh-plugin', 'cordis.patch.yml')))
  assert.match(readFileSync(join(out, 'dsh-plugin', 'index.js'), 'utf8'), /export function apply\(\) \{\}/)

  // Zips are non-empty archives with the local-file signature.
  for (const host of ['opencode', 'codex', 'claude', 'dsh-plugin', 'hermes', 'pi']) {
    const zip = readFileSync(join(out, host, `${host}-${VERSION}.zip`))
    assert.equal(zip.readUInt32LE(0), 0x04034b50)
    assert.ok(zip.length > 500)
  }

  // README includes release ecosystem links and conservative touch wording.
  const readme = readFileSync(join(out, 'README.md'), 'utf8')
  assert.match(readme, /https:\/\/motionpad\.genius-gh\.com\//)
  assert.match(readme, /https:\/\/motionpad-plaza\.genius-gh\.com\//)
  assert.match(readme, /MotionPad&nbsp;Play/)
  assert.match(readme, /依遊戲與 App 版本支援/)
  assert.match(readme, /QR code × Armor Edge AI 運動分析/)

  // --check passes, then catches a tampered file.
  const check = spawnSync(process.execPath, [join(ROOT, 'tools', 'build-release.mjs'), '--out', out, '--check'], { encoding: 'utf8', cwd: ROOT })
  assert.equal(check.status, 0, check.stderr)
  assert.match(check.stdout, /Release OK/)
  writeFileSync(join(out, 'README.md'), `${readme}\ntampered\n`)
  const broken = spawnSync(process.execPath, [join(ROOT, 'tools', 'build-release.mjs'), '--out', out, '--check'], { encoding: 'utf8', cwd: ROOT })
  assert.notEqual(broken.status, 0)
  assert.match(broken.stderr, /Release verification failed/)
})
