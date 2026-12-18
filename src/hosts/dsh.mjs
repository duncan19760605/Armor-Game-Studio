import { join } from 'node:path'
import { DEFAULT_API_KEY_ENV, MCP_DISABLED_TOOLS } from '../constants.mjs'
import { piModel } from './pi.mjs'

function yamlValue(value, indent) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value).map(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v)
      ? `\n${' '.repeat(indent)}${k}:${yamlValue(v, indent + 2)}`
      : `\n${' '.repeat(indent)}${k}: ${JSON.stringify(v)}`)).join('')
  }
  return ` ${JSON.stringify(value)}`
}

function settingsYaml(ctx) {
  // llm-pi-ai is built on pi-ai, so the model uses the same fields as Pi's models.json.
  const model = piModel(ctx)
  const extra = ['reasoning', 'samplingParams', 'samplingParamsByThinkingLevel', 'compat']
    .filter((key) => model[key] !== undefined)
    .map((key) => `          ${key}:${yamlValue(model[key], 12)}`)
  return [
    '# ROG MotionPad model fragment for DeepSeek Harness.',
    '# Merge under llm-pi-ai.providers in the DSH settings/config used by this installation.',
    'llm-pi-ai:',
    '  providers:',
    '    armor:',
    '      api: openai-completions',
    `      baseURL: ${JSON.stringify(ctx.baseUrl)}`,
    `      apiKeyEnv: ${JSON.stringify(DEFAULT_API_KEY_ENV)}`,
    '      models:',
    `        - id: ${JSON.stringify(ctx.modelId)}`,
    `          contextWindow: ${ctx.context}`,
    `          maxTokens: ${ctx.profile.maxOutputTokens}`,
    ...extra,
    '',
  ].join('\n')
}

function bundleReadme(ctx) {
  return [
    '# ROG MotionPad bundle for DeepSeek Harness',
    '',
    'This folder is installed by `rog-mp install --host dsh`. It is a bundle of host artifacts, not a claim that DSH auto-loads them.',
    '',
    '1. Make the skill visible to DSH using its skill/plugin discovery (the skill is at `~/.dsh/skills/rog-motionpad/SKILL.md`).',
    '2. Merge `settings.fragment.yaml` into the DSH model provider settings so the `armor` provider uses the local endpoint.',
    `3. Use a runtime/tool policy (DSH plugin or settings) to keep these hard rules outside the skill text: no read of the key folder, no upload, workspace-confined paths, no parallel long tools.`,
    '4. CLI-first is recommended. MCP is optional and only present when installed with `--with-mcp`.',
    '',
    `Armor endpoint: ${ctx.baseUrl}`,
    `Model ID: ${ctx.modelId}`,
    `Context window at install: ${ctx.context} tokens (raise only after a passing stress probe).`,
    '',
  ].join('\n')
}

export function planDsh(ctx) {
  const root = join(ctx.home, '.dsh')
  const bundle = join(root, 'rog-motionpad')
  const files = [
    { path: join(root, 'skills', 'rog-motionpad', 'SKILL.md'), content: `${ctx.core.skillText}\n`, note: 'ROG entry skill' },
    { path: join(bundle, 'persona.md'), content: `${ctx.core.persona}\n`, note: 'ROG persona text' },
    { path: join(bundle, 'settings.fragment.yaml'), content: settingsYaml(ctx), note: 'DSH model provider fragment' },
    { path: join(bundle, 'README.md'), content: bundleReadme(ctx), note: 'bundle merge instructions' },
  ]
  if (ctx.withMcp) {
    const mcp = {
      mcpServers: {
        'motionpad-studio': {
          command: 'mpstudio-mcp',
          args: ['--root', ctx.projectDir, '--disable', MCP_DISABLED_TOOLS.join(',')],
        },
      },
    }
    files.push({ path: join(bundle, 'mcp.fragment.json'), content: `${JSON.stringify(mcp, null, 2)}\n`, note: 'optional MCP fragment' })
  }
  const notes = [
    'DSH config formats vary by version, so the installer writes a bundle plus fragments and never rewrites DSH settings.',
    `Skills path: ~/.dsh/skills/rog-motionpad/SKILL.md; bundle path: ~/.dsh/rog-motionpad/.`,
    'Use a DSH plugin or runtime policy for hard restrictions (key files, uploads, path confinement); skills are guidance, not enforcement.',
    `Armor endpoint: ${ctx.baseUrl}; context window: ${ctx.context} tokens.`,
  ]
  return { files, notes }
}
