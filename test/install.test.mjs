import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { installPreset, rollbackInstall } from '../src/install.mjs'

const hardware = { platform: 'win32', ramGB: 64, vramGB: 16, gpuName: 'test gpu' }
const offlineFetch = async () => {
  throw new Error('offline in test')
}

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'rog-install-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  const project = join(home, 'work', 'my-game')
  mkdirSync(project, { recursive: true })
  return { root, home, project }
}

test('dry run writes nothing and lists actions', async (t) => {
  const { home, project } = sandbox(t)
  const result = await installPreset({ host: 'opencode', home, projectDir: project, modelId: 'qwen-test', hardware, fetchImpl: offlineFetch })
  assert.equal(result.applied, false)
  assert.ok(result.actions.length > 0)
  assert.equal(existsSync(join(home, '.config', 'opencode', 'opencode.json')), false)
})

test('OpenCode fresh install: provider, agent, skill, commands, and rollback', async (t) => {
  const { home, project } = sandbox(t)
  const result = await installPreset({ host: 'opencode', home, projectDir: project, modelId: 'qwen-test', hardware, fetchImpl: offlineFetch, apply: true })
  assert.equal(result.applied, true)
  const config = JSON.parse(readFileSync(join(home, '.config', 'opencode', 'opencode.json'), 'utf8'))
  assert.equal(config.providers.armor.settings.baseURL, 'http://127.0.0.1:2918/v1')
  assert.equal(config.providers.armor.models['qwen-local'].modelID, 'qwen-test')
  assert.equal(config.providers.armor.models['qwen-local'].limit.context, 65536)
  assert.equal(config.default_agent, 'rog-motionpad')
  const agent = readFileSync(join(home, '.config', 'opencode', 'agents', 'rog-motionpad.md'), 'utf8')
  assert.match(agent, /model: armor\/qwen-local/)
  assert.match(agent, /resource: "~\/\.config\/motionpad-studio\/\*\*"/)
  assert.match(agent, /action: subagent/)
  assert.ok(existsSync(join(home, '.config', 'opencode', 'skills', 'rog-motionpad', 'SKILL.md')))
  assert.ok(existsSync(join(home, '.config', 'opencode', 'commands', 'rog-start.md')))
  assert.equal(config.mcp, undefined)

  const rolled = rollbackInstall({ host: 'opencode', home })
  assert.equal(rolled.restored.length, result.actions.length)
  assert.equal(existsSync(join(home, '.config', 'opencode', 'opencode.json')), false)
  assert.equal(existsSync(join(home, '.config', 'opencode', 'agents', 'rog-motionpad.md')), false)
})

test('OpenCode re-install merges JSON and preserves unrelated keys; rollback restores previous version', async (t) => {
  const { home, project } = sandbox(t)
  const dir = join(home, '.config', 'opencode')
  mkdirSync(dir, { recursive: true })
  const original = { theme: 'dark', providers: { other: { name: 'Other' } } }
  writeFileSync(join(dir, 'opencode.json'), JSON.stringify(original, null, 2))
  await installPreset({ host: 'opencode', home, projectDir: project, modelId: 'qwen-one', hardware, fetchImpl: offlineFetch, apply: true })
  const merged = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'))
  assert.equal(merged.theme, 'dark')
  assert.equal(merged.providers.other.name, 'Other')
  assert.equal(merged.providers.armor.models['qwen-local'].modelID, 'qwen-one')

  await installPreset({ host: 'opencode', home, projectDir: project, modelId: 'qwen-two', hardware, fetchImpl: offlineFetch, apply: true })
  const second = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'))
  assert.equal(second.providers.armor.models['qwen-local'].modelID, 'qwen-two')
  rollbackInstall({ host: 'opencode', home })
  const restored = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'))
  assert.equal(restored.providers.armor.models['qwen-local'].modelID, 'qwen-one')
  assert.equal(restored.theme, 'dark')
})

test('OpenCode JSONC with comments is not rewritten; a fragment is written instead', async (t) => {
  const { home, project } = sandbox(t)
  const dir = join(home, '.config', 'opencode')
  mkdirSync(dir, { recursive: true })
  const commentConfig = '{\n  // keep me\n  "theme": "dark"\n}\n'
  writeFileSync(join(dir, 'opencode.jsonc'), commentConfig)
  const result = await installPreset({ host: 'opencode', home, projectDir: project, modelId: 'qwen-test', hardware, fetchImpl: offlineFetch, apply: true })
  assert.equal(readFileSync(join(dir, 'opencode.jsonc'), 'utf8'), commentConfig)
  const fragment = JSON.parse(readFileSync(join(dir, 'rog-motionpad.fragment.jsonc'), 'utf8'))
  assert.equal(fragment.providers.armor.models['qwen-local'].modelID, 'qwen-test')
  assert.ok(result.notes.some((n) => /merge the providers\.armor block/.test(n)))
})

test('Pi install merges models.json, writes skills/prompts, and supports optional MCP', async (t) => {
  const { home, project } = sandbox(t)
  const dir = join(home, '.pi', 'agent')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'models.json'), JSON.stringify({ providers: { other: { baseUrl: 'http://x/v1' } } }))
  await installPreset({ host: 'pi', home, projectDir: project, modelId: 'qwen-test', hardware, withMcp: true, fetchImpl: offlineFetch, apply: true })
  const models = JSON.parse(readFileSync(join(dir, 'models.json'), 'utf8'))
  assert.equal(models.providers.other.baseUrl, 'http://x/v1')
  assert.equal(models.providers.armor.api, 'openai-completions')
  assert.equal(models.providers.armor.compat.supportsDeveloperRole, false)
  assert.equal(models.providers.armor.models[0].id, 'qwen-test')
  assert.equal(models.providers.armor.models[0].contextWindow, 65536)
  assert.ok(existsSync(join(dir, 'skills', 'rog-motionpad', 'SKILL.md')))
  assert.ok(existsSync(join(dir, 'prompts', 'rog-check.md')))
  const mcp = JSON.parse(readFileSync(join(dir, 'mcp.json'), 'utf8'))
  assert.equal(mcp.mcpServers['motionpad-studio'].command, 'mpstudio-mcp')
  assert.ok(mcp.mcpServers['motionpad-studio'].args.includes('--disable'))
})

test('Claude Code install writes skill, commands, agent, optional MCP fragment, and leaves settings untouched', async (t) => {
  const { home, project } = sandbox(t)
  const claudeDir = join(home, '.claude')
  mkdirSync(claudeDir, { recursive: true })
  writeFileSync(join(claudeDir, 'settings.json'), '{"theme":"dark"}\n')
  const result = await installPreset({
    host: 'claude',
    home,
    projectDir: project,
    modelId: 'qwen-test',
    hardware,
    device: { vendor: 'ASUS', model: 'ROG', isAsus: true },
    withMcp: true,
    fetchImpl: offlineFetch,
    apply: true,
  })
  assert.equal(result.host, 'claude')
  assert.equal(readFileSync(join(claudeDir, 'settings.json'), 'utf8'), '{"theme":"dark"}\n')
  const agent = readFileSync(join(claudeDir, 'agents', 'rog-motionpad.md'), 'utf8')
  assert.match(agent, /name: rog-motionpad/)
  assert.match(agent, /model: inherit/)
  assert.match(agent, /薩摩亞商傑尼斯/)
  assert.ok(existsSync(join(claudeDir, 'skills', 'rog-motionpad', 'SKILL.md')))
  for (const name of ['rog-start', 'rog-resume', 'rog-ideas', 'rog-check', 'rog-export']) {
    assert.ok(existsSync(join(claudeDir, 'commands', `${name}.md`)), `${name}.md exists`)
  }
  const mcp = JSON.parse(readFileSync(join(claudeDir, 'rog-motionpad.mcp.fragment.json'), 'utf8'))
  assert.equal(mcp.mcpServers['motionpad-studio'].command, 'mpstudio-mcp')
  assert.ok(result.notes.some((n) => /does not change Claude sign-in or model settings/.test(n)))

  rollbackInstall({ host: 'claude', home })
  assert.ok(existsSync(join(claudeDir, 'settings.json')))
  assert.equal(existsSync(join(claudeDir, 'agents', 'rog-motionpad.md')), false)
})

test('Claude Code without MCP writes no MCP fragment', async (t) => {
  const { home, project } = sandbox(t)
  await installPreset({
    host: 'claude',
    home,
    projectDir: project,
    modelId: 'qwen-test',
    hardware,
    device: { vendor: 'ASUS', model: 'ROG', isAsus: true },
    fetchImpl: offlineFetch,
    apply: true,
  })
  assert.equal(existsSync(join(home, '.claude', 'rog-motionpad.mcp.fragment.json')), false)
})

test('Hermes fresh home gets config/SOUL; existing config is left untouched with a fragment', async (t) => {
  const fresh = sandbox(t)
  await installPreset({ host: 'hermes', home: fresh.home, projectDir: fresh.project, modelId: 'qwen-test', hardware, fetchImpl: offlineFetch, apply: true })
  const config = readFileSync(join(fresh.home, '.hermes', 'config.yaml'), 'utf8')
  assert.match(config, /provider: "custom"/)
  assert.match(config, /default: "qwen-test"/)
  assert.ok(existsSync(join(fresh.home, '.hermes', 'SOUL.md')))
  assert.ok(existsSync(join(fresh.home, '.hermes', 'skills', 'rog-motionpad', 'SKILL.md')))

  const existing = sandbox(t)
  const hermes = join(existing.home, '.hermes')
  mkdirSync(hermes, { recursive: true })
  const original = 'model:\n  default: "my-existing-model"\n'
  writeFileSync(join(hermes, 'config.yaml'), original)
  writeFileSync(join(hermes, 'SOUL.md'), 'my soul')
  await installPreset({ host: 'hermes', home: existing.home, projectDir: existing.project, modelId: 'qwen-test', hardware, fetchImpl: offlineFetch, apply: true })
  assert.equal(readFileSync(join(hermes, 'config.yaml'), 'utf8'), original)
  assert.equal(readFileSync(join(hermes, 'SOUL.md'), 'utf8'), 'my soul')
  const fragment = readFileSync(join(hermes, 'rog-motionpad', 'config.fragment.yaml'), 'utf8')
  assert.match(fragment, /qwen-test/)
})

test('DSH writes a bundle, skill, model fragment, and optional MCP fragment', async (t) => {
  const { home, project } = sandbox(t)
  await installPreset({ host: 'dsh', home, projectDir: project, modelId: 'qwen-test', hardware, withMcp: true, fetchImpl: offlineFetch, apply: true })
  assert.ok(existsSync(join(home, '.dsh', 'skills', 'rog-motionpad', 'SKILL.md')))
  const fragment = readFileSync(join(home, '.dsh', 'rog-motionpad', 'settings.fragment.yaml'), 'utf8')
  assert.match(fragment, /api: openai-completions/)
  assert.match(fragment, /contextWindow: 65536/)
  const mcp = JSON.parse(readFileSync(join(home, '.dsh', 'rog-motionpad', 'mcp.fragment.json'), 'utf8'))
  assert.ok(mcp.mcpServers['motionpad-studio'])
})

test('Codex fresh home gets config, bridge URL, skill, and prompts; existing config is untouched', async (t) => {
  const fresh = sandbox(t)
  await installPreset({ host: 'codex', home: fresh.home, projectDir: fresh.project, modelId: 'qwen-test', hardware, bridgeUrl: 'http://127.0.0.1:2999/v1', fetchImpl: offlineFetch, apply: true })
  const config = readFileSync(join(fresh.home, '.codex', 'config.toml'), 'utf8')
  assert.match(config, /wire_api = "responses"/)
  assert.match(config, /base_url = "http:\/\/127\.0\.0\.1:2999\/v1"/)
  assert.match(config, /\[profiles\.rog-motionpad\]/)
  assert.match(config, /include_instructions = true/)
  const profileFile = readFileSync(join(fresh.home, '.codex', 'rog-motionpad.config.toml'), 'utf8')
  assert.match(profileFile, /wire_api = "responses"/)
  assert.match(profileFile, /base_url = "http:\/\/127\.0\.0\.1:2999\/v1"/)
  assert.doesNotMatch(profileFile, /\[profiles\./)
  assert.match(config, /model_context_window = 65536/)
  assert.match(config, /model_auto_compact_token_limit = 51200/)
  assert.ok(existsSync(join(fresh.home, '.agents', 'skills', 'rog-motionpad', 'SKILL.md')))
  assert.ok(existsSync(join(fresh.home, '.codex', 'prompts', 'rog-start.md')))

  const existing = sandbox(t)
  const codex = join(existing.home, '.codex')
  mkdirSync(codex, { recursive: true })
  const original = 'model = "my-existing-model"\n'
  writeFileSync(join(codex, 'config.toml'), original)
  const result = await installPreset({ host: 'codex', home: existing.home, projectDir: existing.project, modelId: 'qwen-test', hardware, withMcp: true, fetchImpl: offlineFetch, apply: true })
  assert.equal(readFileSync(join(codex, 'config.toml'), 'utf8'), original)
  const fragment = readFileSync(join(codex, 'rog-motionpad', 'config.toml'), 'utf8')
  assert.match(fragment, /\[mcp_servers\.motionpad-studio\]/)
  assert.match(fragment, /enabled_tools = \["create", "build", "preview", "playtest", "check", "status", "export", "handoff_status"\]/)
  assert.ok(result.notes.some((n) => /left untouched/.test(n)))
})

test('no model supplied uses a placeholder with a clear note, and edge profile is chosen for 32/12', async (t) => {
  const { home, project } = sandbox(t)
  const result = await installPreset({ host: 'pi', home, projectDir: project, hardware: { ramGB: 32, vramGB: 12 }, fetchImpl: offlineFetch })
  assert.equal(result.profile, 'edge-32g-12g')
  assert.equal(result.modelId, 'REPLACE_WITH_ARMOR_MODEL_ID')
  assert.ok(result.notes.some((n) => /placeholder/.test(n)))
  assert.equal(result.context, 32768)
})

test('context above profile start adds a warning, and above maximum is rejected', async (t) => {
  const { home, project } = sandbox(t)
  const result = await installPreset({ host: 'pi', home, projectDir: project, modelId: 'qwen-test', hardware: { ramGB: 32, vramGB: 12 }, context: 65536, fetchImpl: offlineFetch })
  assert.ok(result.notes.some((n) => /stress-context 65536/.test(n)))
  await assert.rejects(
    () => installPreset({ host: 'pi', home, projectDir: project, modelId: 'qwen-test', hardware: { ramGB: 32, vramGB: 12 }, context: 500000, fetchImpl: offlineFetch }),
    /exceeds the profile maximum/,
  )
})

test('install --apply writes the context plan; explicit context is confirmed and existing confirmed context is preserved', async (t) => {
  const { home, project } = sandbox(t)
  const contextFile = join(project, '.rog-motionpad', 'context.json')

  const first = await installPreset({ host: 'pi', home, projectDir: project, modelId: 'qwen-test', hardware, device: { vendor: 'ASUS', model: 'ROG', isAsus: true }, fetchImpl: offlineFetch, apply: true })
  const defaultState = JSON.parse(readFileSync(contextFile, 'utf8'))
  assert.equal(defaultState.contextTokens, 65536)
  assert.equal(defaultState.confirmed, false)
  assert.equal(defaultState.source, 'profile-default')
  assert.equal(defaultState.plan.compactAtTokens, 51200)
  assert.equal(first.compactAtTokens, 51200)

  const second = await installPreset({ host: 'pi', home, projectDir: project, modelId: 'qwen-test', hardware, device: { vendor: 'ASUS', model: 'ROG', isAsus: true }, context: 131072, fetchImpl: offlineFetch, apply: true })
  const explicit = JSON.parse(readFileSync(contextFile, 'utf8'))
  assert.equal(explicit.contextTokens, 131072)
  assert.equal(explicit.confirmed, true)
  assert.equal(explicit.source, 'install-option')
  assert.equal(explicit.plan.compactAtTokens, 102400)
  assert.equal(second.compactAtTokens, 102400)

  writeFileSync(contextFile, JSON.stringify({ ...explicit, contextTokens: 131072, confirmed: true, source: 'person', modelId: 'qwen-test', plan: explicit.plan }))
  await installPreset({ host: 'pi', home, projectDir: project, modelId: 'qwen-test', hardware, device: { vendor: 'ASUS', model: 'ROG', isAsus: true }, fetchImpl: offlineFetch, apply: true })
  const preserved = JSON.parse(readFileSync(contextFile, 'utf8'))
  assert.equal(preserved.source, 'person')
  assert.equal(preserved.contextTokens, 131072)
})

test('unknown host is rejected', async (t) => {
  const { home, project } = sandbox(t)
  await assert.rejects(() => installPreset({ host: 'nope', home, projectDir: project, modelId: 'x', hardware, fetchImpl: offlineFetch }), /unknown host/)
})

test('install proactively reports non-ASUS hardware and non-Armor endpoints in notes and JSON', async (t) => {
  const { home, project } = sandbox(t)
  const result = await installPreset({
    host: 'pi',
    home,
    projectDir: project,
    modelId: 'qwen-test',
    hardware,
    device: { vendor: 'Dell Inc.', model: 'XPS 15', isAsus: false },
    baseUrl: 'http://127.0.0.1:8000/v1',
    fetchImpl: offlineFetch,
  })
  assert.equal(result.optimizedForAsus, false)
  assert.equal(result.compatibility.isAsus, false)
  assert.equal(result.compatibility.armorApiRecognized, false)
  assert.ok(result.notes.some((n) => /not recognized as an ASUS device/.test(n)))
  assert.ok(result.notes.some((n) => /not recognized as the Armor Edge AI API/.test(n)))
  assert.equal(result.baseUrl, 'http://127.0.0.1:8000/v1')
})

test('install on an ASUS device with the default Armor endpoint has no compatibility notice', async (t) => {
  const { home, project } = sandbox(t)
  const result = await installPreset({
    host: 'pi',
    home,
    projectDir: project,
    modelId: 'qwen-test',
    hardware,
    device: { vendor: 'ASUSTeK COMPUTER INC.', model: 'ROG Strix G16', isAsus: true },
    fetchImpl: offlineFetch,
  })
  assert.equal(result.optimizedForAsus, true)
  assert.deepEqual(result.compatibility.notices, [])
  assert.equal(result.notes.some((n) => /not recognized as/.test(n)), false)
})

test('host configs carry llama.cpp sampling and the profile thinking switch', async (t) => {
  const edge = { platform: 'win32', ramGB: 32, vramGB: 12, gpuName: 'test gpu' }
  const oc = sandbox(t)
  await installPreset({ host: 'opencode', home: oc.home, projectDir: oc.project, modelId: 'qwen-test', hardware: edge, fetchImpl: offlineFetch, apply: true })
  const config = JSON.parse(readFileSync(join(oc.home, '.config', 'opencode', 'opencode.json'), 'utf8'))
  const body = config.providers.armor.models['qwen-local'].body
  assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false })
  assert.equal(body.top_k, 20)
  assert.equal(body.min_p, 0)
  assert.equal(body.parallel_tool_calls, false)

  const pi = sandbox(t)
  await installPreset({ host: 'pi', home: pi.home, projectDir: pi.project, modelId: 'qwen-test', hardware, fetchImpl: offlineFetch, apply: true })
  const models = JSON.parse(readFileSync(join(pi.home, '.pi', 'agent', 'models.json'), 'utf8'))
  assert.equal(models.$schema, 'https://pi.dev/schemas/models.schema.json')
  const model = models.providers.armor.models[0]
  assert.equal(model.reasoning, true)
  assert.equal(model.compat.thinkingFormat, 'qwen-chat-template')
  assert.equal(model.samplingParams.temperature, 0.6)
  assert.equal(model.samplingParamsByThinkingLevel.off.top_p, 0.8)

  const hermes = sandbox(t)
  await installPreset({ host: 'hermes', home: hermes.home, projectDir: hermes.project, modelId: 'qwen-test', hardware, fetchImpl: offlineFetch, apply: true })
  assert.match(readFileSync(join(hermes.home, '.hermes', 'config.yaml'), 'utf8'), /context_length: 65536/)
})

test('Claude --local writes an opt-in Armor settings layer that rollback removes; other hosts reject --local', async (t) => {
  const { home, project } = sandbox(t)
  const claudeDir = join(home, '.claude')
  mkdirSync(claudeDir, { recursive: true })
  writeFileSync(join(claudeDir, 'settings.json'), '{"theme":"dark"}\n')
  const result = await installPreset({ host: 'claude', home, projectDir: project, modelId: 'qwen-test', hardware, device: { vendor: 'ASUS', isAsus: true }, local: true, fetchImpl: offlineFetch, apply: true })
  const file = join(claudeDir, 'rog-motionpad', 'settings.local-armor.json')
  const settings = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(settings.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:2918/anthropic')
  assert.equal(settings.env.ANTHROPIC_MODEL, 'qwen-test')
  assert.equal(settings.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'qwen-test')
  assert.equal(settings.env.ANTHROPIC_SMALL_FAST_MODEL, undefined)
  assert.equal(readFileSync(join(claudeDir, 'settings.json'), 'utf8'), '{"theme":"dark"}\n')
  assert.ok(result.notes.some((n) => /claude --settings/.test(n)))
  assert.equal(result.compatibility.cloudSavingsNotice ?? null, null)
  rollbackInstall({ host: 'claude', home })
  assert.equal(existsSync(file), false)
  await assert.rejects(installPreset({ host: 'pi', home, projectDir: project, modelId: 'q', hardware, local: true, fetchImpl: offlineFetch }), /--local only applies/)
})
