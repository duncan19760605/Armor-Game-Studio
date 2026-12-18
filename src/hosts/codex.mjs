import { join } from 'node:path'
import { DEFAULT_API_KEY_ENV, MCP_ALLOWED_TOOLS, MCP_DISABLED_TOOLS } from '../constants.mjs'
import { readTextIfExists } from '../util.mjs'

function tomlArray(values) {
  return `[${values.map((value) => JSON.stringify(value)).join(', ')}]`
}

function configToml(ctx, { profileOnly = false } = {}) {
  const lines = [
    '# ROG MotionPad profile fragment for Codex.',
    '# Codex custom providers use the Responses API; rog-mp bridge translates it to Armor chat completions.',
    '# The bridge is required at the base_url below. Run: rog-mp bridge',
  ]
  if (!profileOnly) {
    lines.push(
      `model = ${JSON.stringify(ctx.modelId)}`,
      'model_provider = "armor"',
      `model_context_window = ${ctx.context}`,
      `model_auto_compact_token_limit = ${ctx.compactAtTokens}`,
      `developer_instructions = ${JSON.stringify('For any MotionPad floor-mat game request, load the rog-motionpad skill first and follow the upstream mpstudio skills.')}`,
    )
  }
  lines.push(
    '',
    '[profiles.rog-motionpad]',
    `model = ${JSON.stringify(ctx.modelId)}`,
    'model_provider = "armor"',
    `model_context_window = ${ctx.context}`,
    `model_auto_compact_token_limit = ${ctx.compactAtTokens}`,
    '',
    '[model_providers.armor]',
    'name = "Armor EdgeAI (via rog-mp bridge)"',
    `base_url = ${JSON.stringify(ctx.bridgeUrl)}`,
    'wire_api = "responses"',
    `env_key = ${JSON.stringify(DEFAULT_API_KEY_ENV)}`,
    'stream_idle_timeout_ms = 300000',
    'request_max_retries = 1',
    'stream_max_retries = 1',
    '',
    '[skills]',
    'include_instructions = true',
  )
  if (ctx.withMcp) {
    lines.push(
      '',
      '[mcp_servers.motionpad-studio]',
      'command = "mpstudio-mcp"',
      `args = ${tomlArray(['--root', ctx.projectDir, '--disable', MCP_DISABLED_TOOLS.join(',')])}`,
      'startup_timeout_sec = 20',
      'tool_timeout_sec = 300',
      `enabled_tools = ${tomlArray(MCP_ALLOWED_TOOLS)}`,
      'default_tools_approval_mode = "prompt"',
    )
  }
  lines.push('')
  return lines.join('\n')
}

// Current Codex selects a profile file, $CODEX_HOME/<name>.config.toml, with --profile <name>.
// This file is self-contained so it works without touching an existing config.toml.
function profileFileToml(ctx) {
  return [
    '# Codex profile file. Start with: codex --profile rog-motionpad (run rog-mp bridge first).',
    `model = ${JSON.stringify(ctx.modelId)}`,
    'model_provider = "armor"',
    `model_context_window = ${ctx.context}`,
    `model_auto_compact_token_limit = ${ctx.compactAtTokens}`,
    `developer_instructions = ${JSON.stringify('For any MotionPad floor-mat game request, load the rog-motionpad skill first and follow the upstream mpstudio skills.')}`,
    '',
    '[model_providers.armor]',
    'name = "Armor EdgeAI (via rog-mp bridge)"',
    `base_url = ${JSON.stringify(ctx.bridgeUrl)}`,
    'wire_api = "responses"',
    `env_key = ${JSON.stringify(DEFAULT_API_KEY_ENV)}`,
    'stream_idle_timeout_ms = 300000',
    'request_max_retries = 1',
    'stream_max_retries = 1',
    ...(ctx.withMcp
      ? [
          '',
          '[mcp_servers.motionpad-studio]',
          'command = "mpstudio-mcp"',
          `args = ${tomlArray(['--root', ctx.projectDir, '--disable', MCP_DISABLED_TOOLS.join(',')])}`,
          'startup_timeout_sec = 20',
          'tool_timeout_sec = 300',
          `enabled_tools = ${tomlArray(MCP_ALLOWED_TOOLS)}`,
        ]
      : []),
    '',
  ].join('\n')
}

export function planCodex(ctx) {
  const codex = join(ctx.home, '.codex')
  const files = [
    { path: join(ctx.home, '.agents', 'skills', 'rog-motionpad', 'SKILL.md'), content: `${ctx.core.skillText}\n`, note: 'ROG entry skill (user scope)' },
    { path: join(codex, 'rog-motionpad', 'config.fragment.toml'), content: configToml(ctx, { profileOnly: true }), note: 'Codex config fragment' },
    { path: join(codex, 'rog-motionpad', 'config.toml'), content: configToml(ctx), note: 'complete Codex ROG config fragment (fresh config if config.toml is absent)' },
    { path: join(codex, 'rog-motionpad.config.toml'), content: profileFileToml(ctx), note: 'Codex profile file for codex --profile rog-motionpad' },
  ]
  for (const command of ctx.core.commands) {
    files.push({
      path: join(codex, 'prompts', `${command.name}.md`),
      content: `---\ndescription: ${command.description}\n---\n\n${command.body}\n`,
      note: `prompt ${command.name}`,
    })
  }
  const notes = [
    `Codex needs the Responses-to-chat bridge: run "rog-mp bridge" (listens on ${ctx.bridgeUrl}, forwards to Armor). The bridge is experimental and must be verified against your Codex version.`,
    'The config keeps skill instructions on (skills.include_instructions) and names the skill in developer_instructions. You can also invoke $rog-motionpad or /rog-start.',
    'The bridge sends the profile\'s Qwen sampling and thinking switch to Armor whenever Codex leaves them unset (see rog-mp bridge output).',
    `Context window: ${ctx.context} tokens. Raise only after a passing stress probe; compact at ${ctx.compactAtTokens} tokens (25/32 of context; 128K -> 100K).`,
    'MCP is optional (--with-mcp) and uses the 8-tool allowlist with a 300 s timeout. CLI-first needs no MCP entry.',
  ]
  const configPath = join(codex, 'config.toml')
  const existing = readTextIfExists(configPath)
  if (existing === null) {
    files.push({ path: configPath, content: configToml(ctx), note: 'new Codex config from the ROG fragment' })
    notes.push('No existing Codex config was found, so ~/.codex/config.toml was created from the fragment.')
  } else {
    notes.push('Existing ~/.codex/config.toml was left untouched. Start with: codex --profile rog-motionpad (uses ~/.codex/rog-motionpad.config.toml). On a Codex version that still reads [profiles.<name>] tables, merge ~/.codex/rog-motionpad/config.fragment.toml instead. Project-level config cannot set model_providers.')
  }
  return { files, notes }
}
