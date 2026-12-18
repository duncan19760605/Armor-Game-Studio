import { join } from 'node:path'
import { MCP_DISABLED_TOOLS } from '../constants.mjs'
import { llamaRequestFields } from '../llamacpp.mjs'
import { readTextIfExists } from '../util.mjs'

const MODEL_ALIAS = 'qwen-local'

function providerEntry(ctx) {
  return {
    name: 'Armor EdgeAI (local, via ROG MotionPad preset)',
    env: ['ROG_ARMOR_API_KEY'],
    package: '@opencode/ai/providers/openai-compatible',
    settings: { baseURL: ctx.baseUrl },
    models: {
      [MODEL_ALIAS]: {
        modelID: ctx.modelId,
        name: `Armor: ${ctx.modelId}`,
        capabilities: { tools: true },
        limit: { context: ctx.context, output: ctx.profile.maxOutputTokens },
        // Merged into every request: Qwen sampling (llama-server defaults differ) and the thinking switch.
        body: { ...llamaRequestFields(ctx.profile), parallel_tool_calls: Boolean(ctx.profile.parallelToolCalls) },
      },
    },
  }
}

function mcpEntry(ctx) {
  return {
    type: 'local',
    command: ['mpstudio-mcp', '--root', ctx.projectDir, '--disable', MCP_DISABLED_TOOLS.join(',')],
    enabled: true,
  }
}

function agentMarkdown(ctx) {
  const frontmatter = [
    '---',
    'description: ROG MotionPad floor-mat game designer, builder, and verifier on this ASUS ROG machine (local Armor EdgeAI model)',
    'mode: primary',
    `model: armor/${MODEL_ALIAS}`,
    'steps: 24',
    'permissions:',
    '  - action: "*"',
    '    resource: "*"',
    '    effect: ask',
    '  - action: read',
    '    resource: "*"',
    '    effect: allow',
    '  - action: glob',
    '    resource: "*"',
    '    effect: allow',
    '  - action: grep',
    '    resource: "*"',
    '    effect: allow',
    '  - action: edit',
    '    resource: "*"',
    '    effect: allow',
    '  - action: skill',
    '    resource: "*"',
    '    effect: allow',
    '  - action: shell',
    '    resource: "mpstudio *"',
    '    effect: allow',
    '  - action: shell',
    '    resource: "mpstudio.cmd *"',
    '    effect: allow',
    '  - action: shell',
    '    resource: "rog-mp *"',
    '    effect: allow',
    '  - action: shell',
    '    resource: "git *"',
    '    effect: allow',
    '  - action: read',
    '    resource: "~/.config/motionpad-studio/**"',
    '    effect: deny',
    '  - action: read',
    '    resource: "**/author-ed25519*"',
    '    effect: deny',
    '  - action: edit',
    '    resource: "~/.config/motionpad-studio/**"',
    '    effect: deny',
    '  - action: edit',
    '    resource: "**/author-ed25519*"',
    '    effect: deny',
    '  - action: shell',
    '    resource: "mpstudio key *"',
    '    effect: deny',
    '  - action: shell',
    '    resource: "mpstudio.cmd key *"',
    '    effect: deny',
    '  - action: shell',
    '    resource: "*author-ed25519*"',
    '    effect: deny',
    '  - action: shell',
    '    resource: "*motionpad-studio/author*"',
    '    effect: deny',
    '  - action: webfetch',
    '    resource: "*"',
    '    effect: deny',
    '  - action: websearch',
    '    resource: "*"',
    '    effect: deny',
    '  - action: subagent',
    '    resource: "*"',
    '    effect: deny',
    '---',
    '',
  ].join('\n')
  return `${frontmatter}${ctx.core.persona}\n`
}

export function planOpencode(ctx) {
  const base = join(ctx.home, '.config', 'opencode')
  const files = [
    { path: join(base, 'skills', 'rog-motionpad', 'SKILL.md'), content: `${ctx.core.skillText}\n`, note: 'ROG entry skill' },
    { path: join(base, 'agents', 'rog-motionpad.md'), content: agentMarkdown(ctx), note: 'OpenCode primary agent' },
  ]
  for (const command of ctx.core.commands) {
    files.push({
      path: join(base, 'commands', `${command.name}.md`),
      content: `---\ndescription: ${command.description}\nagent: rog-motionpad\n---\n\n${command.body}\n`,
      note: `command /${command.name}`,
    })
  }

  const notes = []
  const jsonPath = join(base, 'opencode.json')
  const jsoncPath = join(base, 'opencode.jsonc')
  const existingPath = readTextIfExists(jsonPath) !== null ? jsonPath : readTextIfExists(jsoncPath) !== null ? jsoncPath : null
  let config = {}
  let canMerge = true
  let mergeTarget = jsonPath
  if (existingPath) {
    const text = readTextIfExists(existingPath)
    mergeTarget = existingPath
    try {
      config = text.trim() === '' ? {} : JSON.parse(text)
      if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new Error('top level is not an object')
    } catch {
      canMerge = false
    }
  }
  if (canMerge) {
    config.providers = { ...(config.providers ?? {}), armor: providerEntry(ctx) }
    if (!config.default_agent) config.default_agent = 'rog-motionpad'
    if (ctx.withMcp) config.mcp = { ...(config.mcp ?? {}), 'motionpad-studio': mcpEntry(ctx) }
    files.push({
      path: mergeTarget,
      content: `${JSON.stringify(config, null, 2)}\n`,
      note: existingPath ? 'merge provider/default agent into existing JSON config' : 'new OpenCode config with Armor provider',
    })
  } else {
    const fragment = {
      providers: { armor: providerEntry(ctx) },
      default_agent: 'rog-motionpad',
      ...(ctx.withMcp ? { mcp: { 'motionpad-studio': mcpEntry(ctx) } } : {}),
    }
    files.push({
      path: join(base, 'rog-motionpad.fragment.jsonc'),
      content: `${JSON.stringify(fragment, null, 2)}\n`,
      note: 'config fragment because existing opencode config contains comments or is unreadable',
    })
    notes.push(`${existingPath} contains comments or is not plain JSON. The preset wrote rog-motionpad.fragment.jsonc; merge the providers.armor block by hand.`)
  }
  notes.push('Select the rog-motionpad agent in OpenCode (new configs set it as default). CLI-first: MCP is only added with --with-mcp.')
  notes.push(`Armor endpoint: ${ctx.baseUrl}; context window: ${ctx.context} tokens. Raise it only after rog-mp probe --stress-context passes.`)
  notes.push(`Model requests carry Qwen sampling and thinking ${llamaRequestFields(ctx.profile).chat_template_kwargs.enable_thinking ? 'on' : 'off'} through the model's "body" field (OpenCode V2 config).`)
  return { files, notes }
}
