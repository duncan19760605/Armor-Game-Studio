import { join } from 'node:path'
import { DEFAULT_API_KEY_ENV, MCP_DISABLED_TOOLS } from '../constants.mjs'
import { readTextIfExists } from '../util.mjs'

function configYaml(ctx) {
  const lines = [
    '# ROG MotionPad profile fragment for Hermes Agent.',
    '# Merge this model block into ~/.hermes/config.yaml (only one top-level model: key).',
    'model:',
    `  default: ${JSON.stringify(ctx.modelId)}`,
    '  provider: "custom"',
    `  base_url: ${JSON.stringify(ctx.baseUrl)}`,
    `  key_env: ${JSON.stringify(DEFAULT_API_KEY_ENV)}`,
    `  context_length: ${ctx.context}`,
  ]
  if (ctx.withMcp) {
    lines.push(
      '',
      '# Optional Studio MCP server. CLI-first use needs no MCP entry.',
      'mcp_servers:',
      '  motionpad-studio:',
      '    command: "mpstudio-mcp"',
      `    args: [${['--root', ctx.projectDir, '--disable', MCP_DISABLED_TOOLS.join(',')].map((v) => JSON.stringify(v)).join(', ')}]`,
      '    enabled: true',
    )
  }
  lines.push('')
  return lines.join('\n')
}

export function planHermes(ctx) {
  const hermes = join(ctx.home, '.hermes')
  const files = [
    { path: join(hermes, 'skills', 'rog-motionpad', 'SKILL.md'), content: `${ctx.core.skillText}\n`, note: 'ROG entry skill' },
    { path: join(hermes, 'rog-motionpad', 'persona.md'), content: `${ctx.core.persona}\n`, note: 'ROG SOUL/persona text' },
    { path: join(hermes, 'rog-motionpad', 'config.fragment.yaml'), content: configYaml(ctx), note: 'Hermes model/MCP fragment' },
  ]
  const notes = [
    `Set ${DEFAULT_API_KEY_ENV} in the environment (any non-empty value on loopback); do not store it in the project or in config.yaml.`,
    'Hermes is used CLI-first: its terminal toolset plus the rog-motionpad skill is enough. MCP is optional (--with-mcp).',
    `Armor endpoint: ${ctx.baseUrl}; context window: ${ctx.context} tokens (context_length in the model block). Keep auxiliary vision/compression models disabled on 32 GB machines.`,
    'Hermes has no documented per-model sampling setting, so the server\'s sampling applies. If Armor EdgeAI lets you set sampling, use temperature 0.7, top_p 0.8, top_k 20, min_p 0 for Qwen without thinking.',
  ]
  if (process.platform === 'win32') {
    notes.push('A native Windows Hermes install keeps its home in %LOCALAPPDATA%\\hermes rather than ~/.hermes; if that is your setup, copy the written files there (WSL2 installs use ~/.hermes).')
  }
  const configPath = join(hermes, 'config.yaml')
  const existing = readTextIfExists(configPath)
  if (existing === null) {
    files.push({ path: configPath, content: configYaml(ctx), note: 'new Hermes config from the ROG fragment' })
    const soulPath = join(hermes, 'SOUL.md')
    if (readTextIfExists(soulPath) === null) {
      files.push({ path: soulPath, content: `${ctx.core.persona}\n`, note: 'ROG persona as Hermes SOUL' })
    }
    notes.push('A new config.yaml and SOUL.md were written because the home had no Hermes config yet.')
  } else {
    notes.push('Existing ~/.hermes/config.yaml and SOUL.md were left untouched. Merge ~/.hermes/rog-motionpad/config.fragment.yaml into the model block; if you want the ROG identity, copy persona.md into SOUL.md.')
  }
  return { files, notes }
}
