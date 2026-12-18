#!/usr/bin/env node
// Builds the installable Release folder from the single source: core/, profiles/, src/hosts/.
// Usage: node tools/build-release.mjs [--out <dir>] [--check]
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_BASE_URL,
  DEFAULT_BRIDGE_URL,
  MCP_ALLOWED_TOOLS,
  MCP_DISABLED_TOOLS,
  PACKAGE_NAME,
  PACKAGE_ROOT,
  PLACEHOLDER_MODEL,
  UPSTREAM,
} from '../src/constants.mjs'
import { TOKEN_LIMITS, fixedTextTokens } from '../src/budget.mjs'
import { buildContextPlan } from '../src/context-plan.mjs'
import { loadCore } from '../src/core-assets.mjs'
import { claudePluginFiles } from '../src/hosts/claude.mjs'
import { HOSTS } from '../src/hosts/index.mjs'
import { getProfile } from '../src/profiles.mjs'
import { atomicWrite, ensureDir, firstLine } from '../src/util.mjs'

const VERSION = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')).version
const DEFAULT_OUT = resolve(PACKAGE_ROOT, '..', '..', 'Release')
const DEFAULT_PROFILE = getProfile('edge-32g-12g')
const FIXED_ZIP_TIME = 0x0000 // 00:00:00, deterministic
const FIXED_ZIP_DATE = 0x0021 // 1980-01-01

function parseCli(argv) {
  const out = { outDir: DEFAULT_OUT, check: false }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') out.check = true
    else if (argv[i] === '--out') out.outDir = resolve(argv[++i])
    else throw new Error(`unknown option ${argv[i]}`)
  }
  return out
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function listFiles(dir, base = dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) listFiles(full, base, out)
    else if (entry.isFile()) out.push(posix.normalize(relative(base, full).split('\\').join('/')))
  }
  return out.sort()
}

function writeFile(root, rel, content) {
  const file = join(root, ...rel.split('/'))
  ensureDir(dirname(file))
  writeFileSync(file, content.endsWith('\n') ? content : `${content}\n`, 'utf8')
}

function fakeContext(staging) {
  const contextPlan = buildContextPlan(DEFAULT_PROFILE.startContext, DEFAULT_PROFILE)
  return {
    home: join(staging, '_fakehome'),
    projectDir: '.',
    profile: DEFAULT_PROFILE,
    modelId: PLACEHOLDER_MODEL,
    baseUrl: DEFAULT_BASE_URL,
    bridgeUrl: DEFAULT_BRIDGE_URL,
    context: DEFAULT_PROFILE.startContext,
    compactAtTokens: contextPlan.compactAtTokens,
    contextPlan,
    withMcp: false,
    core: loadCore(),
  }
}

function hostPlan(ctx, hostId) {
  return HOSTS[hostId].plan(ctx)
}

function relFromHome(ctx, filePath) {
  return posix.normalize(relative(ctx.home, filePath).split('\\').join('/'))
}

function stripPrefix(rel, prefix) {
  return rel.startsWith(prefix) ? rel.slice(prefix.length) : null
}

// --- deterministic ZIP (stored entries; good for small host bundles) ---
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function makeZip(root, files) {
  const localParts = []
  const centralParts = []
  let offset = 0
  for (const rel of files) {
    const data = readFileSync(join(root, ...rel.split('/')))
    const name = Buffer.from(rel, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(FIXED_ZIP_TIME, 10)
    local.writeUInt16LE(FIXED_ZIP_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, name, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(FIXED_ZIP_TIME, 12)
    central.writeUInt16LE(FIXED_ZIP_DATE, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, name)
    offset += local.length + name.length + data.length
  }
  const centralBuffer = Buffer.concat(centralParts)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralBuffer.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...localParts, centralBuffer, end])
}

// --- package READMEs and release documents ---
function hostReadme(host) {
  const common = `ASUS ROG MotionPad Game Studio Agent · Release ${VERSION}\n\nThis package is proprietary software provided under an intellectual-property collaboration between Genius Holding (薩摩亞商傑尼斯, Samoa; Armor EdgeAI and MotionPad) and ASUS. Genius Holding currently only agrees to ASUS using this Game Agent for development. See LICENSE.md.\n`
  const map = {
    opencode: `# OpenCode package\n\nContents:\n- \`opencode.json\`: Armor provider (model ID placeholder), default agent.\n- \`agents/rog-motionpad.md\`: primary agent with permissions.\n- \`commands/rog-*.md\`: /rog-start, /rog-resume, /rog-ideas, /rog-check, /rog-export.\n- \`skills/rog-motionpad/SKILL.md\`: entry skill.\n\nEasiest install (creates a per-machine config with your real model ID and backs up existing files):\n\n\`\`\`text\nrog-mp install --host opencode --model <Armor 模型 ID> --project <工作區> --apply\n\`\`\`\n\nManual use: copy \`agents/\`, \`commands/\`, \`skills/\` and merge the \`providers.armor\` block from \`opencode.json\` into \`~/.config/opencode/opencode.json\` (or a project \`.opencode/\`). CLI-first; add \`--with-mcp\` to \`rog-mp install\` only when a restricted 8-tool MCP server is needed.\n`,
    pi: `# Pi Agent package\n\nContents: \`models.json\`, \`skills/rog-motionpad/SKILL.md\`, \`prompts/rog-*.md\`.\n\nEasiest install:\n\n\`\`\`text\nrog-mp install --host pi --model <Armor 模型 ID> --project <工作區> --apply\n\`\`\`\n\nManual use: merge \`providers.armor\` from \`models.json\` into \`~/.pi/agent/models.json\`, then copy \`skills/\` and \`prompts/\` into \`~/.pi/agent/\`. CLI-first; no MCP needed.\n`,
    hermes: `# Hermes Agent package\n\nContents: \`SOUL.md\`, \`config.yaml.example\`, \`rog-motionpad/config.fragment.yaml\`, \`rog-motionpad/persona.md\`, \`skills/rog-motionpad/SKILL.md\`.\n\nEasiest install:\n\n\`\`\`text\nrog-mp install --host hermes --model <Armor 模型 ID> --project <工作區> --apply\n\`\`\`\n\nThe installer creates \`config.yaml\` and \`SOUL.md\` only when the Hermes home has none; otherwise it leaves existing files untouched and writes a fragment. Manual use: copy \`skills/rog-motionpad\` into \`~/.hermes/skills/\`, merge the model block from \`rog-motionpad/config.fragment.yaml\` into \`~/.hermes/config.yaml\`, and optionally copy \`SOUL.md\` into \`~/.hermes/SOUL.md\`. CLI-first.\n`,
    codex: `# Codex package\n\nContents:\n- \`plugin/\`: Codex plugin manifest, skill, and optional MCP layout.\n- \`prompts/rog-*.md\`: prompt files for \`~/.codex/prompts/\`.\n- \`profile/rog-motionpad.config.toml\`: profile/config layer using the experimental Responses→Chat bridge and placeholder model ID.\n\nInstall:\n\n1. Install MotionPad Studio 0.1.2 and \`rog-mp\`.\n2. Run the release installer \`install\\Install-Asus-Rog-MotionPad.ps1 -Target codex -Model <Armor 模型 ID> -Project <工作區>\` or use \`rog-mp install --host codex --model <Armor 模型 ID> --project <工作區> --apply\`.\n3. Start the bridge in another terminal before Codex:\n\n\`\`\`text\nrog-mp bridge --upstream http://127.0.0.1:2918/v1 --port 2919\n\`\`\`\n\n4. Copy \`profile/rog-motionpad.config.toml\` to \`~/.codex/rog-motionpad.config.toml\` (a self-contained Codex profile file) and start with \`codex --profile rog-motionpad\`. On a Codex version that still reads \`[profiles.<name>]\` tables, merge \`profile/config.fragment.toml\` into \`~/.codex/config.toml\` instead. The bridge is experimental until verified with your Codex version and live Armor EdgeAI.\n`,
    claude: `# Claude Code package\n\nThis folder is a local Claude Code plugin marketplace:\n\n- \`.claude-plugin/marketplace.json\`: marketplace entry for the plugin under \`./plugin\`.\n- \`plugin/\`: \`.claude-plugin/plugin.json\`, \`skills/rog-motionpad/SKILL.md\`, \`commands/rog-*.md\`, \`agents/rog-motionpad.md\`.\n\nUse the plugin directly:\n\n\`\`\`text\nclaude --plugin-dir <Release>\\claude\\plugin\n\`\`\`\n\nOr add the local marketplace:\n\n\`\`\`text\nclaude plugin marketplace add <Release>\\claude\nclaude plugin install asus-rog-motionpad@asus-rog-motionpad\n\`\`\`\n\nAlternatively, \`rog-mp install --host claude --project <工作區> --apply\` installs user-level skill/command/agent files under \`~/.claude/\`.\n\nBy default Claude Code manages its own model provider; this preset does not change Claude sign-in or model settings. Optional local mode: \`rog-mp install --host claude --local --model <Armor 模型 ID> --apply\` writes \`~/.claude/rog-motionpad/settings.local-armor.json\` (ANTHROPIC_BASE_URL \`http://127.0.0.1:2918/anthropic\`, the Armor model for every model alias); start with \`claude --settings <that file>\`. \`~/.claude/settings.json\` is never changed. Prefer a 64K+ context for local mode: Claude Code's own system prompt and tools are large. If Claude is using a cloud LLM API, preflight / the entry skill surfaces the ASUS GPU Armor Edge AI token-savings notice. CLI-first; MCP is optional.\n`,
    dsh: `# DeepSeek Harness plugin package\n\nContents:\n- \`package.json\`, \`index.js\`, \`cordis.patch.yml\`: DSH bundle package following the plugin-bundle contract (inert plugin; no custom tools added).\n- \`skills/rog-motionpad/SKILL.md\`: bundled entry skill to expose through DSH workspace/user skill discovery.\n- \`settings.fragment.yaml\`: Armor \`openai-completions\` provider fragment.\n- \`mcp.optional.json\`: optional 8-tool Studio MCP server fragment.\n- \`README.md\`.\n\nInstall / verify (requires your DSH version):\n\n\`\`\`text\ndsh plugin --profile web add <path-to-this-folder>\ndsh plugin --profile web list\ndsh --profile web --dump-config\n\`\`\`\n\nAdd \`skills/rog-motionpad\` to the skill location your DSH version loads (or copy it to \`~/.dsh/skills/\`), and merge \`settings.fragment.yaml\` into the model settings. Runtime policy for key files, uploads, and workspace paths belongs in a DSH plugin/runtime policy; skills are guidance. The package structure is based on the DSH plugin-bundle contract; **live loading in a real DSH install has not been verified here**.\n`,
  }
  return `${common}\n${map[host]}`
}

function rootReadme() {
  return `# ASUS ROG MotionPad Game Studio Agent · Release ${VERSION}

本目錄是可直接安裝到不同 coding-agent 的 **Asus ROG × Armor EdgeAI × MotionPad Studio** agent preset 發行包。核心 CLI 與各宿主套件都由同一份 \`core/\`、\`profiles/\`、\`src/hosts/\` 產生。

> **智財合作與使用範圍**：本 Game Agent 由薩摩亞商傑尼斯（Genius Holding, Samoa；Armor EdgeAI 與 MotionPad 的開發公司）與 ASUS 智財合作提供。Genius Holding 目前僅同意 ASUS 使用本 Game Agent 進行開發，並以 ASUS 筆電搭配 Armor Edge AI API 為最佳化目標。詳見 \`LICENSE.md\`。

## 目錄

| 路徑 | 用途 |
|---|---|
| \`core/asus-rog-motionpad-agent-${VERSION}.tgz\` | 全域 CLI \`rog-mp\`、profiles、文件與設計 HTML |
| \`opencode/\` | OpenCode agent、commands、skill、provider 設定 |
| \`codex/\` | Codex plugin、prompts、profile config（需 bridge） |
| \`claude/\` | Claude Code 本機 plugin marketplace 與 plugin |
| \`dsh-plugin/\` | DeepSeek Harness plugin bundle、skill、model/MCP fragments |
| \`hermes/\` | Hermes SOUL、config fragment、skill |
| \`pi/\` | Pi Agent models、skills、prompts（選用） |
| \`install/\` | Windows PowerShell 與 POSIX 安裝腳本 |
| \`Asus-Armor-Game-design.html\` | 完整重新設計流程與邏輯（可離線開啟） |
| \`manifest.json\`、\`checksums.sha256\` | 檔案清單與 sha256 |

## Armor EdgeAI API 參考

官方文件：https://armor-edgeai.com/api/

- 本機端點預設 \`http://127.0.0.1:2918\`：OpenAI 相容 \`/v1/chat/completions\`（SSE 串流）、Anthropic 相容 \`/anthropic/v1\`，以及用於 OCR／語音轉寫的 \`/v1/mcp\`。
- 同一台電腦不需金鑰（任意非空字串）；LAN 模式才需要 \`armor_sk_\` 金鑰，僅在信任網路使用。
- 本 preset 走 \`/v1\`；Codex 經 \`rog-mp bridge\` 轉成 \`/v1/chat/completions\`；Claude Code 維持自己的模型設定（Armor 的 \`/anthropic/v1\` 可供 Anthropic 相容工具手動設定）；\`/v1/mcp\` 不是本 preset 的 Studio MCP。
- 沒有 token 計費或速率方案，上限為硬體；仍受 Armor EULA／AUP 約束。

## 先備條件

1. Windows 10/11 或可執行 Node.js 24+ 的環境。
2. MotionPad Studio ${UPSTREAM.version}：\`npm install -g motionpad-studio\`（或依官方 Release 安裝）。
3. Google Chrome / Chromium（Studio 的 playtest、check、export 需要）。
4. Armor EdgeAI 已安裝並載入模型（建議先用官方 App 確認模型 ID 與 Base URL，預設 \`http://127.0.0.1:2918/v1\`）。
5. 模型 ID 不寫死在發行檔中：請在安裝時用 \`-Model <Armor 模型 ID>\`（PowerShell）或 \`--model <Armor 模型 ID>\`（bash）傳入。

## 快速安裝（Windows PowerShell）

\`\`\`powershell
cd <Release>
.\\install\\Install-Asus-Rog-MotionPad.ps1 -Target opencode -Model "<Armor 模型 ID>" -Project "<工作區>" -DryRun
.\\install\\Install-Asus-Rog-MotionPad.ps1 -Target opencode -Model "<Armor 模型 ID>" -Project "<工作區>"
\`\`\`

\`-Target\` 可為 \`opencode\`、\`codex\`、\`claude\`、\`dsh\`、\`hermes\`、\`pi\` 或 \`all\`。POSIX 請使用 \`./install/install.sh --host opencode --model "<id>" --project "<workspace>"\`。

腳本預設先安裝核心 tgz，再呼叫 \`rog-mp install --host ... --apply\`（既有設定先備份，可用 \`rog-mp rollback --host <host>\` 還原）。Claude 與 DSH 另有 plugin 套件，細節見各自 README。

## 每個新 session

\`\`\`text
rog-mp preflight --project . --json
rog-mp context set <你目前在 Armor 載入的 context，例如 131072> --project . --model <Armor 模型 ID>
rog-mp probe --model <Armor 模型 ID> --stress-context 32768 --json
rog-mp brief .
mpstudio skill motionpad-game
\`\`\`

- 新 session 的入口技能會先說明相容性（非 ASUS／非 Armor 端點／cloud）、主動詢問 Armor 目前的 context，再引導想法或接續 \`status-update.md\`。
- 壓縮門檻為 context 的 25/32（128K → 100K）；接近門檻或 session 結束前更新 \`status-update.md\` 並執行 \`rog-mp status-update .\`。
- 核准模型：Qwen 4 35B-A3B、Qwen 3.8 27B、Qwen 3.6 35B-A3B。Full／Workstation 偏好順序為 Qwen 4 → Qwen 3.8 27B → Qwen 3.6；Edge 為 Qwen 3.6 → Qwen 3.8 → Qwen 4（Qwen 4 在 32 GB 級別會顯示記憶體壓力警告）。

## MotionPad 生態系：從遊戲到手機與 mat

- 官網：https://motionpad.genius-gh.com/
- MotionPad Plaza 開發者網站：https://motionpad-plaza.genius-gh.com/
- 建議流程：完成 \`check\` 並 \`export\` 後，由**使用者本人**註冊／登入 MotionPad Plaza 開發者帳號，在 creator area 上傳製造完成的 \`.mpsg\`（可先保持私人，準備好再公開）。
- 手機下載 **MotionPad&nbsp;Play**（iOS App Store／Android Google Play，實際供應依官網公告）；透過 QR code 或「Open in app」匯入遊戲。依遊戲與 App 版本支援，可使用螢幕觸控操作；接上 MotionPad 則可進行體感遊戲。
- Agent 不會替使用者登入、上傳或發布；快速本機測試仍可使用 \`mpstudio pair <file>.mpsg\`。
- **QR code × Armor Edge AI 運動分析**：MotionPad 規劃中的整合。僅在功能已上線且遊戲支援時才引導使用者掃碼，不捏造 API 端點或資料欄位。

## 已驗證與未驗證

- 已驗證：自動化測試、Release 打包與 checksum、HTML Mermaid/SVG 渲染、Claude／DSH plugin 結構與靜態契約、\`check-public.py\`。
- 未驗證：六個宿主套件的真實端到端流程、真實 Armor EdgeAI 模型 probe／速度／128K 壓力、Claude Code 實際載入 plugin、DSH 實際安裝 plugin、Codex bridge 對真實 Armor 的完整工具呼叫。請見 \`RELEASE-NOTES.md\` 與 \`manifest.json\` 的 \`hostVerified\` 欄位。
`
}

function releaseNotes() {
  return `# Release notes · ${VERSION}

## 新增

- **Claude Code adapter**：本機 plugin marketplace、\`.claude-plugin/plugin.json\`、skill、commands、agent persona；預設不改 Claude 模型供應商，\`--local\` 另寫選用的 Armor 本地設定層（\`claude --settings\`）。
- **llama.cpp 最佳化（0.4.0）**：profile 內建 Qwen 取樣與 thinking 開關並送到各宿主；preflight 從 llama.cpp \`/props\` 讀實際 context；probe 加測 prompt 處理速度、prefix cache、工具結果迴圈、工具呼叫穩定度與 thinking 控制；bridge 去除 \`<think>\` 並修復文字型工具呼叫；persona 精簡約 63%。
- **DeepSeek Harness plugin 套件**：依 DSH plugin-bundle 契約提供 \`package.json\`（\`dsh.bundle.patch\`）、\`cordis.patch.yml\`、\`index.js\`、bundled skill、model／MCP fragments 與 README。
- **Release 建置器**：\`tools/build-release.mjs\` 從單一來源產生 \`Release/\`、zip、核心 tgz、checksums、manifest、安裝腳本與文件。
- **MotionPad 生態系說明**：官網、MotionPad Plaza 上傳流程、MotionPad&nbsp;Play（iOS／Android）與 QR／Open in app 匯入；QR code × Armor Edge AI 運動分析列為規劃整合。
- 保留 OpenCode、Codex、Hermes、Pi adapter，並延續 v0.2.0 的 context 計畫、\`status-update.md\`、引導式 onboarding、相容性／智財／cloud 提示。

## 模型與 context

- 核准模型：Qwen 4 35B-A3B、Qwen 3.8 27B、Qwen 3.6 35B-A3B。
- Full／Workstation：Qwen 4 → Qwen 3.8 27B → Qwen 3.6；Edge：Qwen 3.6 → Qwen 3.8 27B → Qwen 4（避免預設記憶體壓力）。
- 壓縮門檻 25/32（128K → 102400 tokens）。

## 宿主實機狀態

| Host | 套件 | 宿主實機 |
|---|---|---|
| OpenCode | 完整檔案計畫 | 未驗證 |
| Codex | plugin／profile，需 experimental bridge | 未驗證 |
| Claude Code | plugin／marketplace／使用者檔案 | 未驗證 |
| DeepSeek Harness | plugin-bundle 套件＋fragments | 未驗證（僅靜態契約） |
| Hermes | SOUL／fragment／skill | 未驗證 |
| Pi | models／skills／prompts | 未驗證 |

## 已知限制

- 真實 Armor EdgeAI 模型 probe、速度、記憶體與 128K 壓力仍需實機測試。
- Codex 自訂 provider 使用 Responses API，必須跑 \`rog-mp bridge\`；bridge 目前僅以 mock upstream 測試。
- Claude Code 的模型供應商由其自身管理；本套件不變更其登入或模型設定。
- 官網 FAQ 目前寫「Games are played with their feet on the mat only. There's no touch-screen gameplay, but you can tap through the menus by hand.」；本文件對螢幕觸控採「依遊戲與 App 版本支援」的保守說法，若觸控為確定新功能，請同步更新官網 FAQ。
- QR code × Armor Edge AI 運動分析尚無 API 規格，未包含任何 API 呼叫。
`
}

function installPs1() {
  return `param(
  [ValidateSet('opencode','codex','claude','dsh','hermes','pi','all')]
  [string]$Target = 'opencode',
  [string]$Model = '',
  [string]$Project = (Get-Location).Path,
  [string]$HomeDir = $HOME,
  [switch]$WithMcp,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$ReleaseRoot = Split-Path -Parent $PSScriptRoot
$Version = (Get-Content (Join-Path $ReleaseRoot 'VERSION') -Raw).Trim()
$CorePack = Join-Path $ReleaseRoot ("core\\asus-rog-motionpad-agent-" + $Version + ".tgz")
if (-not (Test-Path $CorePack)) { throw "Core package not found: $CorePack" }
if (-not (Test-Path $HomeDir)) { throw "Home directory not found: $HomeDir" }

$isWindows = ($env:OS -eq 'Windows_NT')
$npm = if ($isWindows) { 'npm.cmd' } else { 'npm' }
$rog = if ($isWindows) { 'rog-mp.cmd' } else { 'rog-mp' }
$targets = if ($Target -eq 'all') { @('opencode','codex','claude','dsh','hermes','pi') } else { @($Target) }

function Invoke-Step([string]$Description, [scriptblock]$Action) {
  if ($DryRun) { Write-Host ("[dry-run] " + $Description); return }
  Write-Host ("== " + $Description)
  & $Action
  if ($LASTEXITCODE -ne 0) { throw ("Step failed (" + $LASTEXITCODE + "): " + $Description) }
}

Write-Host ("ASUS ROG MotionPad Game Studio Agent " + $Version + " | target: " + $Target + " | dry-run: " + $DryRun)
Invoke-Step ("Install core CLI from " + $CorePack) { & $npm install -g $CorePack }

foreach ($t in $targets) {
  $rogArgs = @('install', '--host', $t, '--project', $Project, '--home', $HomeDir, '--apply')
  if ($Model -ne '') { $rogArgs += @('--model', $Model) }
  if ($WithMcp) { $rogArgs += '--with-mcp' }
  Invoke-Step ("Install " + $t + " adapter into " + $HomeDir) { & $rog @rogArgs }

  if ($t -eq 'dsh') {
    $src = Join-Path $ReleaseRoot 'dsh-plugin'
    $dst = Join-Path $HomeDir '.dsh\\plugins\\asus-rog-motionpad'
    Invoke-Step ("Copy DSH plugin bundle to " + $dst) {
      New-Item -ItemType Directory -Force -Path $dst | Out-Null
      Copy-Item -Recurse -Force (Join-Path $src '*') $dst
    }
    Write-Host ("Next: dsh plugin --profile web add " + $dst)
  }
  if ($t -eq 'codex') {
    Write-Host 'Next: start the bridge in another terminal: rog-mp bridge'
  }
  if ($t -eq 'claude') {
    Write-Host ("Portable plugin option: claude --plugin-dir " + (Join-Path $ReleaseRoot 'claude\\plugin'))
  }
}

if (-not $DryRun) {
  Write-Host ''
  Write-Host 'Done. Next session steps:'
  Write-Host '  rog-mp preflight --project . --json'
  Write-Host '  rog-mp context set <Armor context tokens> --project . --model <Armor model ID>'
  Write-Host '  rog-mp probe --model <Armor model ID> --stress-context 32768 --json'
  Write-Host '  rog-mp brief .'
}
`
}

function installSh() {
  return `#!/usr/bin/env bash
set -euo pipefail
TARGET="opencode"
MODEL=""
PROJECT="$PWD"
HOME_DIR="$HOME"
WITH_MCP=0
DRY_RUN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --host) TARGET="$2"; shift 2 ;;
    --model) MODEL="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --home) HOME_DIR="$2"; shift 2 ;;
    --with-mcp) WITH_MCP=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(tr -d '\\r\\n' < "$ROOT/VERSION")"
CORE="$ROOT/core/asus-rog-motionpad-agent-$VERSION.tgz"
[ -f "$CORE" ] || { echo "Core package not found: $CORE" >&2; exit 1; }
[ -d "$HOME_DIR" ] || { echo "Home directory not found: $HOME_DIR" >&2; exit 1; }
if [ "$TARGET" = "all" ]; then TARGETS=(opencode codex claude dsh hermes pi); else TARGETS=("$TARGET"); fi
run() {
  if [ "$DRY_RUN" = "1" ]; then echo "[dry-run] $*"; else echo "== $*"; "$@"; fi
}
echo "ASUS ROG MotionPad Game Studio Agent $VERSION | target: $TARGET | dry-run: $DRY_RUN"
run npm install -g "$CORE"
for t in "\${TARGETS[@]}"; do
  ARGS=(install --host "$t" --project "$PROJECT" --home "$HOME_DIR" --apply)
  if [ -n "$MODEL" ]; then ARGS+=(--model "$MODEL"); fi
  if [ "$WITH_MCP" = "1" ]; then ARGS+=(--with-mcp); fi
  if [ "$DRY_RUN" = "1" ]; then echo "[dry-run] rog-mp \${ARGS[*]}"; else rog-mp "\${ARGS[@]}"; fi
  if [ "$t" = "dsh" ]; then
    SRC="$ROOT/dsh-plugin"
    DST="$HOME_DIR/.dsh/plugins/asus-rog-motionpad"
    if [ "$DRY_RUN" = "1" ]; then echo "[dry-run] copy $SRC -> $DST"; else mkdir -p "$DST"; cp -R "$SRC"/. "$DST"/; echo "Next: dsh plugin --profile web add $DST"; fi
  fi
  if [ "$t" = "codex" ]; then echo "Next: start the bridge in another terminal: rog-mp bridge"; fi
  if [ "$t" = "claude" ]; then echo "Portable plugin option: claude --plugin-dir $ROOT/claude/plugin"; fi
done
if [ "$DRY_RUN" != "1" ]; then
  echo ""
  echo "Done. Next: rog-mp preflight --project . --json ; rog-mp context set <tokens> --project . ; rog-mp brief ."
fi
`
}

function buildStaging(staging) {
  const ctx = fakeContext(staging)
  const core = ctx.core
  // The persona and entry skill sit in every local-model context; refuse a release that lets them grow.
  const tokens = fixedTextTokens(core)
  for (const key of ['persona', 'skill']) {
    if (tokens[key] > TOKEN_LIMITS[key]) throw new Error(`core ${key} is about ${tokens[key]} tokens, above the ${TOKEN_LIMITS[key]} limit; shorten it`)
  }

  // Core tgz
  mkdirSync(join(staging, 'core'), { recursive: true })
  const packDest = join(staging, 'core')
  const packed = process.platform === 'win32'
    ? spawnSync(`npm.cmd pack "${PACKAGE_ROOT.replaceAll('"', '')}" --pack-destination .`, { cwd: packDest, encoding: 'utf8', shell: true })
    : spawnSync('npm', ['pack', PACKAGE_ROOT, '--pack-destination', '.'], { cwd: packDest, encoding: 'utf8' })
  if (packed.status !== 0) throw new Error(`npm pack failed (${packed.status ?? packed.error?.message}): ${packed.stderr || packed.stdout || packed.error?.message || ''}`)
  const tgzName = `asus-rog-motionpad-agent-${VERSION}.tgz`
  const produced = readdirSync(join(staging, 'core')).find((n) => n.endsWith('.tgz'))
  if (!produced) throw new Error('npm pack did not produce a tgz')
  if (produced !== tgzName) throw new Error(`unexpected package file ${produced}; expected ${tgzName}`)

  // Root docs
  copyFileSync(join(PACKAGE_ROOT, 'LICENSE.md'), join(staging, 'LICENSE.md'))
  copyFileSync(join(PACKAGE_ROOT, 'Asus-Armor-Game-design.html'), join(staging, 'Asus-Armor-Game-design.html'))
  writeFile(staging, 'README.md', rootReadme())
  writeFile(staging, 'RELEASE-NOTES.md', releaseNotes())
  writeFile(staging, 'VERSION', `${VERSION}\n`)
  writeFile(staging, 'core/README.md', `# Core CLI\n\nInstall: \`npm install -g asus-rog-motionpad-agent-${VERSION}.tgz\`\n\nThen run \`rog-mp --version\`. The core includes \`rog-mp\`, profiles, docs and the design HTML. MotionPad Studio ${UPSTREAM.version} is a separate upstream install.\n`)

  // OpenCode
  const ocPlan = hostPlan(ctx, 'opencode')
  for (const file of ocPlan.files) {
    const rel = stripPrefix(relFromHome(ctx, file.path), '.config/opencode/')
    if (!rel) continue
    writeFile(join(staging, 'opencode'), rel, file.content)
  }
  writeFile(join(staging, 'opencode'), 'README.md', hostReadme('opencode'))

  // Pi
  const piPlan = hostPlan(ctx, 'pi')
  for (const file of piPlan.files) {
    const rel = stripPrefix(relFromHome(ctx, file.path), '.pi/agent/')
    if (!rel) continue
    writeFile(join(staging, 'pi'), rel, file.content)
  }
  writeFile(join(staging, 'pi'), 'README.md', hostReadme('pi'))

  // Hermes
  const hermesPlan = hostPlan(ctx, 'hermes')
  for (const file of hermesPlan.files) {
    const rel = relFromHome(ctx, file.path)
    let dest = null
    if (rel === '.hermes/SOUL.md') dest = 'SOUL.md'
    else if (rel === '.hermes/config.yaml') dest = 'config.yaml.example'
    else if (rel.startsWith('.hermes/rog-motionpad/')) dest = rel.slice('.hermes/rog-motionpad/'.length)
    else if (rel.startsWith('.hermes/skills/')) dest = rel.slice('.hermes/'.length)
    if (dest) writeFile(join(staging, 'hermes'), dest, file.content)
  }
  // Ensure the model fragment is available even if the plan created a config example.
  const hermesFrag = hermesPlan.files.find((f) => f.path.endsWith('config.fragment.yaml'))
  if (hermesFrag) writeFile(join(staging, 'hermes'), 'rog-motionpad/config.fragment.yaml', hermesFrag.content)
  writeFile(join(staging, 'hermes'), 'README.md', hostReadme('hermes'))

  // Codex
  const codexPlan = hostPlan(ctx, 'codex')
  writeFile(join(staging, 'codex'), 'plugin/.codex-plugin/plugin.json', `${JSON.stringify({
    name: 'asus-rog-motionpad',
    version: VERSION,
    description: 'ASUS ROG MotionPad Game Studio Agent for MotionPad floor-mat games, with local Armor EdgeAI compatibility, context planning and onboarding.',
    author: { name: 'Genius Holding (Samoa) and ASUS' },
    license: 'SEE LICENSE IN LICENSE.md',
    keywords: ['motionpad', 'floor-mat', 'game', 'armor-edgeai', 'asus', 'rog'],
    skills: './skills/',
    interface: {
      displayName: 'ASUS ROG MotionPad Game Studio Agent',
      shortDescription: 'Design, build, check and export MotionPad floor-mat games',
      category: 'Developer Tools',
      capabilities: ['Interactive', 'Write'],
      defaultPrompt: ['Use $rog-motionpad to start or continue a MotionPad floor-mat game'],
    },
  }, null, 2)}`)
  writeFile(join(staging, 'codex'), 'plugin/skills/rog-motionpad/SKILL.md', core.skillText)
  for (const file of codexPlan.files) {
    const rel = relFromHome(ctx, file.path)
    if (rel.startsWith('.codex/prompts/')) writeFile(join(staging, 'codex'), rel.slice('.codex/'.length), file.content)
    if (rel === '.codex/rog-motionpad.config.toml') writeFile(join(staging, 'codex'), 'profile/rog-motionpad.config.toml', file.content)
    if (rel === '.codex/rog-motionpad/config.fragment.toml') writeFile(join(staging, 'codex'), 'profile/config.fragment.toml', file.content)
  }
  writeFile(join(staging, 'codex'), 'README.md', hostReadme('codex'))

  // Claude Code marketplace + plugin
  const claudeRoot = join(staging, 'claude')
  writeFile(claudeRoot, '.claude-plugin/marketplace.json', `${JSON.stringify({
    name: 'asus-rog-motionpad',
    description: 'ASUS ROG MotionPad Game Studio Agent for Claude Code.',
    owner: { name: 'Genius Holding (Samoa) and ASUS' },
    plugins: [{
      name: 'asus-rog-motionpad',
      source: './plugin',
      description: 'ROG MotionPad floor-mat game design, context planning, onboarding and export handoff.',
      category: 'development',
    }],
  }, null, 2)}`)
  writeFile(claudeRoot, 'plugin/.claude-plugin/plugin.json', `${JSON.stringify({
    name: 'asus-rog-motionpad',
    displayName: 'ASUS ROG MotionPad Game Studio Agent',
    version: VERSION,
    description: 'Design, build, verify and export MotionPad floor-mat games on ASUS ROG with Armor EdgeAI context and onboarding rules.',
    author: { name: 'Genius Holding (Samoa) and ASUS' },
    license: 'SEE LICENSE IN LICENSE.md',
    keywords: ['motionpad', 'floor-mat', 'game', 'armor-edgeai', 'asus', 'rog'],
  }, null, 2)}`)
  for (const file of claudePluginFiles(ctx)) writeFile(join(claudeRoot, 'plugin'), file.path, file.content)
  writeFile(claudeRoot, 'README.md', hostReadme('claude'))

  // DSH plugin bundle
  const dshRoot = join(staging, 'dsh-plugin')
  writeFile(dshRoot, 'package.json', `${JSON.stringify({
    name: 'asus-rog-motionpad-bundle',
    version: VERSION,
    private: true,
    description: 'ASUS ROG MotionPad Game Studio Agent bundle for DeepSeek Harness (skill, settings fragment, optional MCP)',
    type: 'module',
    main: 'index.js',
    icon: './icon.svg',
    exports: {
      '.': './index.js',
      './package.json': './package.json',
      './icon': './icon.svg',
    },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    license: 'SEE LICENSE IN LICENSE.md',
  }, null, 2)}`)
  writeFile(dshRoot, 'cordis.patch.yml', `# ROG MotionPad DSH bundle: inert registration; skills and settings travel with this package.\n- insert:\n    - id: asus-rog-motionpad\n      name: 'asus-rog-motionpad-bundle'\n`)
  writeFile(dshRoot, 'index.js', `/** ASUS ROG MotionPad Game Studio Agent: inert DSH plugin row. */\nexport const name = 'asus-rog-motionpad'\n\n/** Nothing to mount here; the skill and fragments carry the workflow. */\nexport function apply() {}\n`)
  writeFile(dshRoot, 'icon.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="ROG MotionPad"><rect width="64" height="64" rx="14" fill="#0b1220"/><rect x="13" y="13" width="38" height="38" rx="8" fill="none" stroke="#d81e45" stroke-width="4"/><path d="M21 32h22M32 21v22" stroke="#f8fafc" stroke-width="4" stroke-linecap="round"/></svg>\n`)
  writeFile(dshRoot, 'skills/rog-motionpad/SKILL.md', core.skillText)
  writeFile(dshRoot, `rog-motionpad/persona.md`, core.persona)
  const dshPlan = hostPlan(ctx, 'dsh')
  const settingsFragment = dshPlan.files.find((f) => f.path.endsWith('settings.fragment.yaml'))
  if (settingsFragment) writeFile(dshRoot, 'settings.fragment.yaml', settingsFragment.content)
  writeFile(dshRoot, 'mcp.optional.json', `${JSON.stringify({
    mcpServers: {
      'motionpad-studio': {
        command: 'mpstudio-mcp',
        args: ['--root', '.', '--disable', MCP_DISABLED_TOOLS.join(',')],
      },
    },
    _notes: `Optional. Only these Studio tools should be exposed: ${MCP_ALLOWED_TOOLS.join(', ')}`,
  }, null, 2)}`)
  writeFile(dshRoot, 'README.md', hostReadme('dsh'))

  // Install scripts
  writeFile(staging, 'install/Install-Asus-Rog-MotionPad.ps1', installPs1())
  writeFile(staging, 'install/install.sh', installSh())

  // Host metadata for manifest
  const hostMeta = [
    ['core', 'Core CLI, profiles, docs, design HTML'],
    ['opencode', 'OpenCode adapter bundle'],
    ['codex', 'Codex plugin/profile bundle (requires bridge)'],
    ['claude', 'Claude Code local marketplace + plugin'],
    ['dsh-plugin', 'DeepSeek Harness plugin bundle'],
    ['hermes', 'Hermes SOUL/fragment/skill bundle'],
    ['pi', 'Pi Agent bundle (optional)'],
  ]

  // Zip each host package
  const zips = []
  for (const [dir] of hostMeta.slice(1)) {
    const files = listFiles(join(staging, dir))
    const zipPath = join(staging, dir, `${dir}-${VERSION}.zip`)
    writeFileSync(zipPath, makeZip(join(staging, dir), files))
    zips.push(`${dir}/${dir}-${VERSION}.zip`)
  }

  // Manifest + checksums
  const allFiles = listFiles(staging).filter((f) => f !== 'checksums.sha256' && f !== 'manifest.json')
  const artifacts = allFiles.map((rel) => {
    const data = readFileSync(join(staging, ...rel.split('/')))
    const top = rel.includes('/') ? rel.split('/')[0] : 'root'
    const host = hostMeta.find(([h]) => h === top)?.[0] ?? 'root'
    return {
      path: rel,
      bytes: data.length,
      sha256: sha256(data),
      group: host,
      ...(rel.endsWith('.zip') ? { archive: true } : {}),
      ...(rel.endsWith('.tgz') ? { archive: true } : {}),
    }
  })
  const manifest = {
    schemaVersion: 1,
    name: PACKAGE_NAME,
    version: VERSION,
    upstreamStudio: UPSTREAM.version,
    generatedAt: new Date().toISOString(),
    license: 'SEE LICENSE.md (Genius Holding × ASUS; currently only agrees to ASUS using this Game Agent for development)',
    hosts: hostMeta.slice(1).map(([id, description]) => ({
      id: id === 'dsh-plugin' ? 'dsh' : id,
      packageDir: id,
      zip: `${id}/${id}-${VERSION}.zip`,
      description,
      hostVerified: false,
    })),
    files: artifacts,
    hostVerifiedNote: 'No coding-agent host was available in the build environment; all hosts remain hostVerified:false until smoke-tested on the target machine.',
  }
  writeFile(staging, 'manifest.json', JSON.stringify(manifest, null, 2))
  const checksumFiles = listFiles(staging).filter((f) => f !== 'checksums.sha256')
  const lines = checksumFiles.map((rel) => `${sha256(readFileSync(join(staging, ...rel.split('/'))))}  ${rel}`)
  writeFile(staging, 'checksums.sha256', lines.join('\n'))
  return { manifest, zips }
}

function syncToRelease(staging, outDir) {
  ensureDir(outDir)
  const oldManifestPath = join(outDir, 'manifest.json')
  let oldFiles = []
  if (existsSync(oldManifestPath)) {
    try {
      const old = JSON.parse(readFileSync(oldManifestPath, 'utf8'))
      oldFiles = (old.files ?? []).map((f) => f.path)
    } catch {}
  }
  const newFiles = listFiles(staging)
  const newSet = new Set(newFiles)
  for (const oldRel of oldFiles) {
    if (!newSet.has(oldRel)) rmSync(join(outDir, ...oldRel.split('/')), { force: true })
  }
  for (const rel of newFiles) {
    const dest = join(outDir, ...rel.split('/'))
    ensureDir(dirname(dest))
    copyFileSync(join(staging, ...rel.split('/')), dest)
  }
  return { removed: oldFiles.filter((f) => !newSet.has(f)).length, written: newFiles.length }
}

function verifyRelease(outDir) {
  const manifestPath = join(outDir, 'manifest.json')
  if (!existsSync(manifestPath)) throw new Error(`manifest not found: ${manifestPath}`)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (manifest.version !== VERSION) throw new Error(`manifest version ${manifest.version} != ${VERSION}`)
  const problems = []
  const required = [
    'README.md',
    'RELEASE-NOTES.md',
    'VERSION',
    'LICENSE.md',
    'Asus-Armor-Game-design.html',
    'install/Install-Asus-Rog-MotionPad.ps1',
    'install/install.sh',
    `core/asus-rog-motionpad-agent-${VERSION}.tgz`,
    'opencode/opencode.json',
    'opencode/agents/rog-motionpad.md',
    'opencode/skills/rog-motionpad/SKILL.md',
    'codex/plugin/.codex-plugin/plugin.json',
    'codex/plugin/skills/rog-motionpad/SKILL.md',
    'codex/profile/rog-motionpad.config.toml',
    'claude/.claude-plugin/marketplace.json',
    'claude/plugin/.claude-plugin/plugin.json',
    'claude/plugin/skills/rog-motionpad/SKILL.md',
    'claude/plugin/agents/rog-motionpad.md',
    'dsh-plugin/package.json',
    'dsh-plugin/cordis.patch.yml',
    'dsh-plugin/index.js',
    'dsh-plugin/skills/rog-motionpad/SKILL.md',
    'dsh-plugin/settings.fragment.yaml',
    'hermes/SOUL.md',
    'hermes/skills/rog-motionpad/SKILL.md',
    'pi/models.json',
    'pi/skills/rog-motionpad/SKILL.md',
  ]
  for (const rel of required) if (!existsSync(join(outDir, ...rel.split('/')))) problems.push(`missing required file: ${rel}`)
  for (const entry of manifest.files) {
    const file = join(outDir, ...entry.path.split('/'))
    if (!existsSync(file)) {
      problems.push(`missing: ${entry.path}`)
      continue
    }
    const data = readFileSync(file)
    if (data.length !== entry.bytes) problems.push(`size mismatch: ${entry.path}`)
    if (sha256(data) !== entry.sha256) problems.push(`sha256 mismatch: ${entry.path}`)
  }
  const checksPath = join(outDir, 'checksums.sha256')
  if (!existsSync(checksPath)) problems.push('missing checksums.sha256')
  else {
    for (const line of readFileSync(checksPath, 'utf8').split(/\r?\n/).filter(Boolean)) {
      const m = /^([0-9a-f]{64})  (.+)$/.exec(line)
      if (!m) {
        problems.push(`bad checksum line: ${line}`)
        continue
      }
      const file = join(outDir, ...m[2].split('/'))
      if (!existsSync(file)) problems.push(`checksum file missing: ${m[2]}`)
      else if (sha256(readFileSync(file)) !== m[1]) problems.push(`checksum mismatch: ${m[2]}`)
    }
  }
  if (problems.length > 0) throw new Error(`Release verification failed:\n${problems.join('\n')}`)
  return { files: manifest.files.length, version: manifest.version }
}

function main() {
  const args = parseCli(process.argv.slice(2))
  if (args.check) {
    const result = verifyRelease(args.outDir)
    console.log(`Release OK: ${result.files} manifest files, version ${result.version} (${args.outDir})`)
    return
  }
  const staging = mkdtempSync(join(tmpdir(), 'asus-rog-release-'))
  try {
    const { manifest } = buildStaging(staging)
    const synced = syncToRelease(staging, args.outDir)
    const verified = verifyRelease(args.outDir)
    console.log(`Built ${manifest.name} ${manifest.version} into ${args.outDir}`)
    console.log(`  files: ${verified.files}; written: ${synced.written}; removed stale: ${synced.removed}`)
    console.log(`  hosts: ${manifest.hosts.map((h) => `${h.id}${h.hostVerified ? '' : ' (unverified)'}`).join(', ')}`)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

main()
