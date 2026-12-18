import { planClaude } from './claude.mjs'
import { planCodex } from './codex.mjs'
import { planDsh } from './dsh.mjs'
import { planHermes } from './hermes.mjs'
import { planOpencode } from './opencode.mjs'
import { planPi } from './pi.mjs'

export const HOSTS = Object.freeze({
  opencode: { id: 'opencode', label: 'OpenCode', plan: planOpencode },
  codex: { id: 'codex', label: 'Codex', plan: planCodex },
  claude: { id: 'claude', label: 'Claude Code', plan: planClaude },
  dsh: { id: 'dsh', label: 'DeepSeek Harness', plan: planDsh },
  hermes: { id: 'hermes', label: 'Hermes Agent', plan: planHermes },
  pi: { id: 'pi', label: 'Pi Agent', plan: planPi },
})

export function listHosts() {
  return Object.values(HOSTS).map((host) => ({ id: host.id, label: host.label }))
}

export function getHost(id) {
  return HOSTS[id] ?? null
}
