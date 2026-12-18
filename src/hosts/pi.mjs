import { join } from 'node:path'
import { MCP_DISABLED_TOOLS } from '../constants.mjs'
import { samplingFor } from '../profiles.mjs'
import { readJson, readTextIfExists } from '../util.mjs'

// Pi model fields (pi.dev models.json): samplingParams is merged into every openai-completions request body.
// The thinking switch for Qwen on llama.cpp is chat_template_kwargs.enable_thinking.
export function piModel(ctx) {
  const on = samplingFor(ctx.profile, 'on')
  const off = samplingFor(ctx.profile, 'off')
  const thinking = samplingFor(ctx.profile).thinking
  const model = {
    id: ctx.modelId,
    name: `Armor: ${ctx.modelId}`,
    reasoning: thinking,
    input: ['text', 'image'],
    contextWindow: ctx.context,
    maxTokens: ctx.profile.maxOutputTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }
  if (thinking) {
    model.samplingParams = on.params
    model.samplingParamsByThinkingLevel = { off: off.params }
    model.compat = { thinkingFormat: 'qwen-chat-template' }
  } else {
    model.samplingParams = { ...off.params, chat_template_kwargs: { enable_thinking: false } }
  }
  return model
}

function modelEntry(ctx) {
  return {
    baseUrl: ctx.baseUrl,
    api: 'openai-completions',
    apiKey: '$ROG_ARMOR_API_KEY',
    compat: {
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      maxTokensField: 'max_tokens',
    },
    models: [piModel(ctx)],
  }
}

export function planPi(ctx) {
  const base = join(ctx.home, '.pi', 'agent')
  const files = [
    { path: join(base, 'skills', 'rog-motionpad', 'SKILL.md'), content: `${ctx.core.skillText}\n`, note: 'ROG entry skill' },
  ]
  for (const command of ctx.core.commands) {
    files.push({
      path: join(base, 'prompts', `${command.name}.md`),
      content: `${command.body}\n`,
      note: `prompt template ${command.name}`,
    })
  }
  const notes = ['Pi is CLI-first: no MCP server is needed. Use the model named "Armor: <model id>" via /model and run /rog-start or /rog-resume.']
  notes.push('Set ROG_ARMOR_API_KEY (any non-empty value on loopback) or edit models.json if the host does not expand the $VAR form.')

  const modelsPath = join(base, 'models.json')
  const existingText = readTextIfExists(modelsPath)
  let models = {}
  let canMerge = true
  if (existingText !== null) {
    try {
      models = JSON.parse(existingText)
      if (models === null || typeof models !== 'object' || Array.isArray(models)) throw new Error('not an object')
    } catch {
      canMerge = false
    }
  }
  const entry = modelEntry(ctx)
  if (canMerge) {
    if (!models.$schema) models = { $schema: 'https://pi.dev/schemas/models.schema.json', ...models }
    models.providers = { ...(models.providers ?? {}), armor: entry }
    files.push({
      path: modelsPath,
      content: `${JSON.stringify(models, null, 2)}\n`,
      note: existingText === null ? 'new Pi models.json with Armor provider' : 'merge Armor provider into Pi models.json',
    })
  } else {
    files.push({
      path: join(base, 'rog-motionpad.models.fragment.json'),
      content: `${JSON.stringify({ providers: { armor: entry } }, null, 2)}\n`,
      note: 'models fragment because existing models.json is not plain JSON',
    })
    notes.push('Existing ~/.pi/agent/models.json could not be parsed as JSON. Merge rog-motionpad.models.fragment.json by hand.')
  }

  if (ctx.withMcp) {
    const mcpPath = join(base, 'mcp.json')
    const existingMcp = readTextIfExists(mcpPath)
    let mcp = {}
    let canMergeMcp = true
    if (existingMcp !== null) {
      try {
        mcp = JSON.parse(existingMcp)
        if (mcp === null || typeof mcp !== 'object' || Array.isArray(mcp)) throw new Error('not an object')
      } catch {
        canMergeMcp = false
      }
    }
    const mcpEntry = {
      type: 'stdio',
      command: 'mpstudio-mcp',
      args: ['--root', ctx.projectDir, '--disable', MCP_DISABLED_TOOLS.join(',')],
    }
    if (canMergeMcp) {
      mcp.mcpServers = { ...(mcp.mcpServers ?? {}), 'motionpad-studio': mcpEntry }
      files.push({
        path: mcpPath,
        content: `${JSON.stringify(mcp, null, 2)}\n`,
        note: 'optional MCP server entry',
      })
      notes.push('MCP was added to Pi mcp.json. This depends on the installed Pi version; if it does not load MCP, remove mcp.json and use CLI.')
    } else {
      files.push({
        path: join(base, 'rog-motionpad.mcp.fragment.json'),
        content: `${JSON.stringify({ mcpServers: { 'motionpad-studio': mcpEntry } }, null, 2)}\n`,
        note: 'MCP fragment because existing mcp.json is not plain JSON',
      })
      notes.push('Existing Pi mcp.json could not be parsed. Merge rog-motionpad.mcp.fragment.json by hand.')
    }
  }
  notes.push(`Armor endpoint: ${ctx.baseUrl}; context window: ${ctx.context} tokens (raise only after a passing stress probe).`)
  return { files, notes }
}
