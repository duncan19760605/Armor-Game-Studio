import { join } from 'node:path'
import { DEFAULT_API_KEY, MCP_DISABLED_TOOLS } from '../constants.mjs'
import { serverRoot } from '../llamacpp.mjs'
import { readTextIfExists } from '../util.mjs'

function agentMarkdown(ctx) {
  return [
    '---',
    'name: rog-motionpad',
    'description: ROG MotionPad floor-mat game designer, builder, and verifier for ASUS ROG machines with Armor EdgeAI (or a cloud LLM with a proactive compatibility notice)',
    'model: inherit',
    '---',
    '',
    ctx.core.persona,
    '',
  ].join('\n')
}

function commandMarkdown(command) {
  return `---\ndescription: ${command.description}\n---\n\n${command.body}\n`
}

function mcpFragment(ctx) {
  return {
    mcpServers: {
      'motionpad-studio': {
        type: 'stdio',
        command: 'mpstudio-mcp',
        args: ['--root', ctx.projectDir, '--disable', MCP_DISABLED_TOOLS.join(',')],
      },
    },
  }
}

// Claude Code appends /v1/messages to ANTHROPIC_BASE_URL; Armor serves its Anthropic-compatible API under /anthropic.
export function armorAnthropicBaseUrl(baseUrl) {
  return `${serverRoot(baseUrl)}/anthropic`
}

/** Opt-in settings layer for `claude --settings <file>`: routes Claude Code to the local Armor model. */
export function localSettings(ctx) {
  return {
    model: ctx.modelId,
    env: {
      ANTHROPIC_BASE_URL: armorAnthropicBaseUrl(ctx.baseUrl),
      // Loopback Armor accepts any non-empty token. For a LAN key, set ANTHROPIC_AUTH_TOKEN in the shell instead.
      ANTHROPIC_AUTH_TOKEN: DEFAULT_API_KEY,
      ANTHROPIC_MODEL: ctx.modelId,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: ctx.modelId,
      ANTHROPIC_DEFAULT_SONNET_MODEL: ctx.modelId,
      ANTHROPIC_DEFAULT_OPUS_MODEL: ctx.modelId,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      API_TIMEOUT_MS: '600000',
    },
  }
}

export function planClaude(ctx) {
  const base = join(ctx.home, '.claude')
  const files = [
    { path: join(base, 'skills', 'rog-motionpad', 'SKILL.md'), content: `${ctx.core.skillText}\n`, note: 'ROG entry skill' },
    { path: join(base, 'agents', 'rog-motionpad.md'), content: agentMarkdown(ctx), note: 'Claude Code agent/persona' },
  ]
  for (const command of ctx.core.commands) {
    files.push({
      path: join(base, 'commands', `${command.name}.md`),
      content: commandMarkdown(command),
      note: `command /${command.name}`,
    })
  }
  if (ctx.withMcp) {
    files.push({
      path: join(base, 'rog-motionpad.mcp.fragment.json'),
      content: `${JSON.stringify(mcpFragment(ctx), null, 2)}\n`,
      note: 'optional MCP fragment (8-tool allowlist)',
    })
  }

  if (ctx.localMode) {
    files.push({
      path: join(base, 'rog-motionpad', 'settings.local-armor.json'),
      content: `${JSON.stringify(localSettings(ctx), null, 2)}\n`,
      note: 'opt-in local model settings layer (claude --settings)',
    })
  }
  const localPath = join(base, 'rog-motionpad', 'settings.local-armor.json')
  const notes = [
    ctx.localMode
      ? `Local mode: start Claude Code with \`claude --settings "${localPath}"\` to use ${ctx.modelId} on Armor (${armorAnthropicBaseUrl(ctx.baseUrl)}). Without --settings, Claude keeps its own sign-in and model. ~/.claude/settings.json is not changed. Run \`rog-mp preflight --provider armor\` in this mode.`
      : 'Claude Code manages its own model provider; this preset does not change Claude sign-in or model settings. If Claude is using a cloud LLM API, run `rog-mp preflight --provider cloud` (or let preflight infer it) to surface the ASUS GPU Armor Edge AI notice. Add --local to also write an opt-in settings file that runs Claude Code on the local Armor model.',
    `Installed user-level skill, commands, and agent under ${base}. For a portable plugin, use the Release claude/plugin folder with: claude --plugin-dir <path>.`,
    `Armor endpoint: ${ctx.baseUrl}; context window: ${ctx.context} tokens; compact at ${ctx.compactAtTokens} tokens (25/32; 128K -> 100K).`,
  ]
  if (ctx.withMcp) {
    notes.push('MCP was written as a fragment. Add it with `claude mcp add --transport stdio motionpad-studio -- mpstudio-mcp ...` or copy it into a trusted project .mcp.json; CLI-first needs no MCP.')
  } else {
    notes.push('CLI-first: no MCP entry is installed. Add --with-mcp for the restricted 8-tool Studio MCP fragment.')
  }

  if (ctx.localMode) {
    notes.push('Claude Code\'s own system prompt and tool definitions are large: on a 32K context they leave little room for the game work, so prefer 64K or more for local mode, and check the probe\'s tool-loop result first. A custom ANTHROPIC_BASE_URL disables Remote Control.')
  }
  const existingSettings = readTextIfExists(join(base, 'settings.json'))
  if (existingSettings !== null) {
    notes.push('Existing ~/.claude/settings.json was left untouched. The preset only adds skill, command, and agent files.')
  }
  return { files, notes }
}

/** Plugin payload used by the Release builder; relative to the plugin root. */
export function claudePluginFiles(ctx) {
  const files = [
    { path: 'skills/rog-motionpad/SKILL.md', content: `${ctx.core.skillText}\n` },
    { path: 'agents/rog-motionpad.md', content: agentMarkdown(ctx) },
  ]
  for (const command of ctx.core.commands) {
    files.push({ path: `commands/${command.name}.md`, content: commandMarkdown(command) })
  }
  if (ctx.withMcp) {
    files.push({ path: '.mcp.json', content: `${JSON.stringify(mcpFragment(ctx), null, 2)}\n` })
  }
  return files
}
