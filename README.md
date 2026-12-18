# ASUS ROG MotionPad Game Studio Agent preset

> **上游來源**：本專案依據 [genius-gh/MotionPad-Studio](https://github.com/genius-gh/MotionPad-Studio)（Apache-2.0）修改優化，針對 ASUS 硬體與 Armor Edge AI（llama.cpp 本地模型）提供專屬的 AI agent 版本。MotionPad Studio 本身需另外安裝（`npm install -g motionpad-studio`），本 repo 不包含其原始碼。

這是一個給 ASUS ROG 機器與 Armor EdgeAI 本地模型使用的 MotionPad floor-mat 遊戲設計 agent preset。它不 fork MotionPad Studio，也不重寫遊戲設計規則：它只提供

- 一個薄的入口技能 `rog-motionpad`，先做硬體／API preflight、主動詢問 Armor context 並建立壓縮計畫、提供新 session 引導式 onboarding，再要求 agent 用 `mpstudio skill motionpad-game` 讀取上游流程；
- 一個小 CLI `rog-mp`，負責 preflight、模型能力 probe、專案摘要、context 計畫、`status-update.md`、宿主 adapter 安裝與 rollback；
- 六個 coding-agent 宿主 adapter：OpenCode、Codex、Claude Code、DeepSeek Harness（plugin bundle）、Hermes、Pi Agent（選用）；
- Release 建置器：`tools/build-release.mjs` 從單一來源產生各宿主套件、zip、核心 tgz、checksums、manifest 與安裝腳本；
- 一個可選的 loopback bridge，把 Codex 的 Responses API 請求轉成 Armor EdgeAI 的 chat completions；
- 測試、評測題目與操作文件。

上游 MotionPad Studio 版本鎖定在 `UPSTREAM.json`（目前 `0.1.2`）。遊戲規則、mat 限制、檢查器與金鑰流程都以已安裝的 MotionPad Studio 為準。

## 智財權與授權

本 preset 是 **薩摩亞商傑尼斯（Genius Holding，Armor EdgeAI 與 MotionPad 的開發公司）與 ASUS 的智財權合作**。Genius Holding 目前僅同意 ASUS 使用本 Game Agent 進行開發，並以 ASUS 筆電搭配 Armor Edge AI API 為最佳化目標。完整條文見 [`LICENSE.md`](LICENSE.md)；若與 Genius Holding 和 ASUS 的最終書面協議不同，以最終協議為準。

- 本套件為專有授權（`package.json` 的 `private: true`、`SEE LICENSE IN LICENSE.md`），不是公開原始碼授權。
- MotionPad Studio 本身仍是 Apache-2.0 的獨立上游專案，本 preset 不打包它的原始碼、技能或 contracts；執行時呼叫已安裝的 MotionPad Studio。
- Armor EdgeAI 的安裝程式、模型權重與啟用序號不包含在本套件中。
- ASUS、ROG、Armor EdgeAI、MotionPad、Genius Holding 等名稱與商標屬於各自權利人。

## 非 ASUS、非 Armor Edge AI 端點與 cloud LLM 提示

這個 Game Design Agent 是針對 **ASUS 筆電 + Armor Edge AI API** 最佳化。`rog-mp preflight`、`rog-mp probe`、`rog-mp install` 會產生 `compatibility` 資訊（`optimizedForAsus`、`isAsus`、`armorApiRecognized`、`licensedUseNotice`、`cloudSavingsNotice`、`notices`）：

- **非 ASUS 硬體**：明確提示這台裝置未被辨識為 ASUS 裝置；此 agent 是為搭配 Armor Edge AI API 的 ASUS 筆電最佳化與授權，目前環境不在支援目標內。
- **非 Armor Edge AI 端點**（不是 `http://127.0.0.1:2918/v1`）：提示端點未被辨識為 Armor Edge AI，其他 API 的結果不具代表性；並說明本 Game Agent 由薩摩亞商傑尼斯（Genius Holding）智財合作提供，Genius Holding 目前僅同意 ASUS 使用本 Game Agent 進行開發。
- **Cloud LLM API／Armor API 未被偵測到**：提示若目前使用 cloud LLM API，ASUS GPU 筆電／桌機有贈送 Armor Edge AI，改用本機模型可節省 token 支出（實際適用機型與活動以 ASUS 公告為準）。可用 `--provider armor|cloud|other-edge` 或環境變數 `ROG_MP_PROVIDER` 明確標示；無法確知宿主供應商時，agent 以條件式說法說明，且只介紹一次。
- 三種情況可同時出現，`notices` 會分開列出。`ready` 仍可能為真（技術上可跑），但 `optimizedForAsus` 會是 `false`。
- Agent 的 persona 與入口技能要求：每次 session 先讀 `compatibility`，主動用使用者的語言說明對應提示；不得在非 ASUS／非 Armor 環境宣稱具備 ASUS/Armor 最佳化。使用者若仍要繼續，agent 要說明這不在支援目標內、結果不具代表性。

硬體、端點與供應商標示只是相容性提示，不是技術上的授權強制執行；真正的授權範圍以 `LICENSE.md` 與最終協議為準。

## Context 詢問、壓縮計畫與 `status-update.md`

Armor EdgeAI 的 OpenAI 相容 API 不一定會回傳目前載入模型實際配置的 context 大小，因此 preset 不猜測，也不把「模型宣稱支援 128K」當成目前 context：

1. preflight 會先試 llama.cpp 的 `GET /props`：若伺服器回報實際載入的 `n_ctx`，preflight 給出 `context.detectedContextTokens`，agent 用一句話告知後執行 `rog-mp context set --detected --project .`，不必請使用者去查。
2. 伺服器沒有回報時，入口技能才要求 agent 主動詢問 context 大小（例如 32K／64K／128K），使用者回答後執行 `rog-mp context set <tokens> --project .`；不知道時用 `--unconfirmed` 先套用 profile 起始值並標記未確認。已記錄的 context 大於伺服器實際值、或伺服器開了多個 slot 時，preflight 會提示。
3. 壓縮門檻採 **25/32（78.125%）**：128K → 100K、64K → 50K、32K → 25K；另產生 task slice 目標與保留量。工作一次只做一個階段／技能，接近門檻前先留下 checkpoint。
4. `status-update.md` 放在專案根目錄：
   - CLI 管理區塊：模型、profile、已確認 context、壓縮門檻、state、check 結果、截圖、下一步；由 `rog-mp status-update .` 自動刷新。
   - Agent 維護區塊：本次完成、保留決策、下一步、未解問題、改過的檔案；agent 在壓縮前與 session 結束前更新。
5. 新 session 以 `rog-mp brief .`、`status-update.md` 與上游技能續做，不依賴聊天記憶。`status-update.md` 不取代 `CONCEPT.md`、`DESIGN-CHOICES.md` 或 Studio 的檢查報告。

## 新 session 引導式 onboarding

每個新 session 都先跑 preflight、提示相容性／授權／cloud 資訊、確認 context。若使用者問「怎麼用」、還沒有具體想法，或專案還沒有 `game.json`，agent 不直接 scaffold，而是：

1. 詢問「你已經有想法，還是要我先生成幾個規劃給你挑？」
2. 需要點子時提供三個簡短起始規劃：單人節奏踩格、雙人 `pairs4` 合作、用格子控制場景。
3. 選定方向後最多問三個問題（人數、mat 是棋盤或控制器、一回合多久），再進入上游 short path。
4. 先說明流程：原型 → playtest 截圖 → check → 需要時才 export；桌上通過不等於手機或真實 mat。

OpenCode、Pi、Codex 也有對應的 `/rog-ideas` 命令或 prompt template；Hermes 與 DeepSeek Harness 由入口技能與 persona 提供同樣的引導。

## 先看硬體 reality check

Armor EdgeAI 的模型目錄列出 **Qwen4 35B-A3B（可看圖）`UD-Q4_K_M` 為 35.2 GB 權重 + 899 MB 視覺元件**。因此：

- **32 GB DRAM + 12 GB VRAM 不是 Qwen4 35B-A3B + 128K context + 30–60 tok/s 的保證組合。** 權重本身已超過系統記憶體，Windows、Armor App、KV cache 與推論緩衝還沒有算進去。
- preset 因此提供三個 profile，不把 128K 寫死：

| Profile | 適用硬體 | 認可模型偏好 | 起始 context |
|---|---|---|---|
| `edge-32g-12g` | 32 GB RAM + 12 GB VRAM | Qwen 3.6 35B-A3B → Qwen 3.8 27B → Qwen 4 35B-A3B（Qwen 4 會標示記憶體壓力風險） | 32K，實測後才提高 |
| `full-64g-16g` | 64 GB RAM + 16 GB VRAM | Qwen 4 35B-A3B → Qwen 3.8 27B → Qwen 3.6 35B-A3B | 64K，實測後才提高 |
| `workstation-128g-24g` | 128 GB RAM + 24 GB VRAM | Qwen 4 35B-A3B → Qwen 3.8 27B → Qwen 3.6 35B-A3B | 128K，仍以 probe 為準 |

本 preset 認可的模型家族是 **Qwen 4 35B-A3B**、**Qwen 3.8 27B**、**Qwen 3.6 35B-A3B**。`full` 與 `workstation` 的順序是 Qwen 4 → Qwen 3.8 27B → Qwen 3.6；`edge` 為適合 32 GB 的 Qwen 3.6 → Qwen 3.8 27B → Qwen 4。Qwen 4 35B-A3B 在 edge 仍可選，但 `avoidByDefault` 會讓 probe／install 提醒記憶體壓力，且 128K 與 30–60 tok/s 必須由該機實測才算數。請確認你的 Armor EdgeAI 版本已提供所選模型。

`rog-mp install` 會依實際硬體選 profile；`--profile` 可以覆寫，但 preflight 會如實說硬體不足。模型 ID 不寫死，會用 `--model`、環境變數 `ROG_ARMOR_MODEL`，或從 Armor 的 `/v1/models` 猜測；猜不到就放 `REPLACE_WITH_ARMOR_MODEL_ID` 並要求重裝。

## llama.cpp 推論最佳化

Armor EdgeAI 以 llama.cpp 提供模型。preset 針對它做了以下調整，全部以 profile 為單一來源：

- **Qwen 取樣與 thinking 開關**：每個 profile 有 `thinking`（edge 為 `off`，full／workstation 為 `on`）與 Qwen 模型卡建議的取樣（非思考 temperature 0.7、top_p 0.8；思考 0.6、0.95；兩者 top_k 20、min_p 0、presence_penalty 1）。llama-server 預設的 min_p 0.05、top_k 40 與 Qwen 建議不同，因此 preset 明確送出。thinking 以 `chat_template_kwargs.enable_thinking` 控制；32K 機器關閉 thinking，避免思考 token 吃掉 context。
- **各宿主怎麼帶**：OpenCode 用模型的 `body`、Pi 與 DSH 用 `samplingParams`（思考 profile 另設 `samplingParamsByThinkingLevel.off` 與 `thinkingFormat: qwen-chat-template`）、Codex 由 `rog-mp bridge` 在 Codex 未指定時補上、Hermes 沒有文件化的取樣設定（用伺服器端設定）、Claude Code 本地模式走 Armor 的 Anthropic 相容端點。
- **固定的 system prompt**：persona 精簡到約 700 tokens（原約 1,900），且不含日期或路徑等動態內容，讓 llama.cpp 的 prompt cache 可以重用前綴；release 建置與測試會擋住 persona／入口技能超過上限。
- **大型上游 reference 分段讀**：technique index 與 finding-codes 各約 30 KB，入口技能要求先存檔再搜尋需要的段落，不整檔讀進 context。`rog-mp budget .` 估算固定文字佔用與壓縮前剩餘 token（估計值）。
- **probe 加測**：prompt 處理速度（llama.cpp `timings.prompt_per_second`）、prefix cache 是否重用、工具結果迴圈（呼叫工具 → 讀回結果 → 引用）、多次工具呼叫成功率與 `<tool_call>` 文字外洩、thinking 能否關閉。`ready` 需要工具迴圈通過。
- **bridge 修復**：去除回覆中的 `<think>` 區塊；模型把工具呼叫寫成文字（Qwen `<tool_call>{...}</tool_call>`）時，只在名稱屬於該次請求的工具時轉回結構化 function call。

## 安裝 preset

需要 Node.js 24 或更新版本。preset 本身沒有第三方 npm 依賴。

```text
cd asus-rog-motionpad-agent
npm install -g .
rog-mp --version
```

Windows PowerShell 若 `rog-mp` 被執行原則擋住，使用 `rog-mp.cmd`。也可以不全域安裝，直接 `node bin/rog-mp.mjs ...`。

MotionPad Studio 仍需另外安裝（依上游 README）：

```text
npm install -g motionpad-studio
```

## Armor EdgeAI API 參考

官方文件：https://armor-edgeai.com/api/

- 本機端點預設 `http://127.0.0.1:2918`：OpenAI 相容 `/v1/chat/completions`（支援 SSE 串流），另有 Anthropic 相容 `/anthropic/v1`，以及 `/v1/mcp`（OCR／語音轉寫）。
- 同一台電腦不需金鑰（多數工具填任意非空字串）；開啟 LAN 模式才需要 `armor_sk_` 金鑰，僅在信任網路使用，勿暴露到公開網路。
- 本 preset 的模型呼叫走 `/v1`；Codex 經 `rog-mp bridge` 轉成 `/v1/chat/completions`；Claude Code 維持自己的模型設定，但 Armor 的 `/anthropic/v1` 可供 Anthropic 相容工具手動設定。`/v1/mcp` 不是本 preset 使用的 Studio MCP。
- Armor API 沒有 token 計費或速率方案，上限是硬體；使用仍受 Armor 的 EULA 與 AUP 約束。

## 使用順序

1. 開啟 Armor EdgeAI，載入模型，記下「API 配置」頁的 Base URL 與模型 ID。預設 Base URL 是 `http://127.0.0.1:2918/v1`；同一台電腦的 API key 可填任意非空字串。啟動宿主前可在 PowerShell 設定 `$env:ROG_ARMOR_API_KEY = "local"`（或其他非空佔位值）；真正的 LAN 金鑰不要放進專案或設定檔。
2. 跑 preflight（不含 probe 的視覺與工具呼叫測試）：

   ```text
   rog-mp preflight --model <Armor 模型 ID> --json
   ```

   若要在使用 cloud LLM 時明確觸發 ASUS GPU 贈送 Armor Edge AI 的提示，可加 `--provider cloud`（或設 `ROG_MP_PROVIDER=cloud`）。非 Armor 端點會自動出現智財授權範圍提示。

3. 確認 context 並產生壓縮計畫。先問使用者在 Armor 目前配置的 context 大小，再執行：

   ```text
   rog-mp context set 131072 --project <專案資料夾> --model <Armor 模型 ID> --json
   ```

   128K 的壓縮門檻是 102400 tokens（25/32）；不確定 context 時加 `--unconfirmed` 先套用 profile 起始值。這個指令也會建立／刷新 `status-update.md`。

4. 跑 probe，確認工具呼叫與工具結果迴圈、串流、視覺、thinking 控制、prompt 處理速度、prefix cache 與生成速度。長 context 要另外做壓力測試；預設不會自動送 128K：

   ```text
   rog-mp probe --model <Armor 模型 ID> --stress-context 32768 --tool-trials 5 --json
   ```

   結果存到目前目錄的 `.rog-motionpad/probe.json`（在專案資料夾執行時即專案內）。`ready` 需要 chat、streaming、tool calling 與工具結果迴圈都通過；`designReviewReady` 另外需要 vision。若 `toolCalling`、`toolLoop` 或 `vision` 失敗，不要用這個模型開始遊戲流程。`--thinking on|off` 可覆寫 profile 的 thinking 設定，`--cache-prefix 0` 可略過 prefix cache 測試。

5. 安裝宿主 adapter（先 dry run，再 `--apply`）：

   ```text
   rog-mp install --host opencode --model <Armor 模型 ID> --project <放遊戲的工作區> --apply
   ```

   既有設定檔會先備份到 `~/.rog-motionpad/backups/<host>/<timestamp>/`，manifest 在 `~/.rog-motionpad/install-<host>.json`。還原：

   ```text
   rog-mp rollback --host opencode
   ```

   `install --apply` 會在專案 `.rog-motionpad/context.json` 寫入這個 profile 的 context 計畫（若已有已確認設定且未指定 `--context` 則保留）。

6. 重新啟動宿主，選用 `rog-motionpad` agent（OpenCode 新設定會設為預設），執行 `/rog-start`、`/rog-ideas` 或直接說「用 ROG preset 做一個 floor-mat 遊戲」。Agent 會先說明相容性／cloud 提示、確認 context，再引導想法或繼續專案。

7. 開發中在 context 接近門檻或 session 結束前，更新 `status-update.md` 的 Session update 區塊，再執行：

   ```text
   rog-mp status-update .
   ```

   這是續做用的狀態文件；新 session 執行 `rog-mp brief .` 後即可接著開發。

## 各宿主

| 宿主 | 安裝內容 | 模型連線 | 備註 |
|---|---|---|---|
| OpenCode | skill、primary agent、`/rog-*` commands、provider 設定 | 直連 Armor `/v1` | 參考宿主；有 permissions 擋金鑰資料夾、網路與 subagent。CLI-first，MCP 用 `--with-mcp` 才加。 |
| Codex | plugin、prompts、profile/config TOML | **需 `rog-mp bridge`** | 橋接器把 Responses 轉成 chat completions；列為 experimental，需用你的 Codex 版本實測。 |
| Claude Code | plugin、marketplace、skill、commands、agent persona；`rog-mp install --host claude` 也會安裝使用者層級檔案 | 預設**不改 Claude 模型供應商**；`--local` 另寫 `~/.claude/rog-motionpad/settings.local-armor.json`，以 `claude --settings <檔案>` 走 Armor `/anthropic` | 若 Claude 使用 cloud LLM，preflight／入口技能會提示 ASUS GPU 贈送 Armor Edge AI；本地模式建議 64K 以上 context（Claude Code 本身的 prompt 與工具很大）；MCP 只在 `--with-mcp` 時寫 fragment。 |
| DeepSeek Harness | `rog-mp install --host dsh` 寫 skill／persona／fragments；Release 的 `dsh-plugin/` 提供符合 DSH plugin-bundle 契約的套件（`dsh.bundle.patch`、`cordis.patch.yml`、`index.js`） | 直連 Armor `/v1`（`openai-completions`） | 不自動改 DSH profile 設定；`dsh plugin --profile web add <path>` 與 skill 位置依你的 DSH 版本確認，宿主實機未驗證。 |
| Hermes | skill、persona、model fragment；沒有既有設定時會建立 `config.yaml` 與 `SOUL.md` | 直連 Armor `/v1` | 既有 `config.yaml`／`SOUL.md` 不覆寫，只寫 fragment 並提示合併。 |
| Pi Agent（選用） | skill、prompts、`models.json`、可選 `mcp.json` | 直連 Armor `/v1`（`openai-completions`） | CLI-first，不依賴 MCP；工具面最小。 |

### Codex bridge

Codex 的自訂 provider 使用 Responses wire API，而 Armor 文件列的是 OpenAI 相容 chat completions 與 Anthropic 相容端點。preset 提供 loopback-only 的翻譯器：

```text
rog-mp bridge --upstream http://127.0.0.1:2918/v1 --port 2919
```

它只監聽本機，支援 `/v1/responses`（串流與非串流）、`/v1/models` 與 `/health`。支援 function tools 與 custom tools；其他 Responses 內建工具會被忽略並記錄警告。**這個 bridge 已用 mock upstream 與測試驗證事件格式，尚未在真實 Armor + Codex 組合上做端到端驗證。**

## MCP 還是 CLI？

預設走 CLI：`mpstudio` 是唯一動作來源，`rog-mp` 只做 preflight、brief、probe、install 與 bridge。這樣 35B 本地模型不用常駐大量 MCP tool schema。

若某宿主或 sandbox 需要 MCP，安裝時加 `--with-mcp`。preset 只留下 8 個 Studio MCP 工具：`create, build, preview, playtest, check, status, export, handoff_status`，其餘用 `--disable` 關閉。手機配對、金鑰、上傳仍由真人經 CLI／Studio 頁面完成。同一宿主不要同時暴露兩套重複動作。

## 安全邊界

- 不讀、不印、不傳遞 passphrase、author key 或備份。Studio 要求真人時，agent 只轉達 `waiting-for-person` 的頁面內容並等待。
- 不上傳、不發布遊戲；遊戲本身沒有網路、帳號、分析或 telemetry。
- OpenCode adapter 用 permissions 擋 `~/.config/motionpad-studio/**`、金鑰檔名、`mpstudio key *`、web 工具與 subagent；其他宿主的技能文字不是強制執行，需靠宿主自己的 permission／sandbox 或 DSH plugin 補強。詳見 `docs/security.md`。
- 安裝器不覆寫 Studio 在 `AGENTS.md` 的 `<!-- motionpad:begin ... -->` 區塊，也不新增會修改該區塊的邏輯。

## MotionPad 生態系與 Release

- 官網：https://motionpad.genius-gh.com/
- MotionPad Plaza 開發者網站：https://motionpad-plaza.genius-gh.com/
- 匯出後流程：由使用者本人註冊／登入 MotionPad Plaza 開發者帳號，在 creator area 上傳 `.mpsg`（可先私人），再於 iOS／Android 下載 MotionPad&nbsp;Play，用 QR code 或「Open in app」匯入。依遊戲與 App 版本支援可使用螢幕觸控操作；接上 MotionPad 則進行體感遊戲。Agent 不登入、不上傳、不發布；快速本機測試仍可用 `mpstudio pair`。
- QR code × Armor Edge AI 運動分析是規劃中的整合：沒有 API 規格前，agent 只在使用者詢問且功能已上線時說明流程，不捏造端點或資料欄位。
- Release 輸出（`asus-rog-motionpad-agent-0.4.0`）：

```text
node tools/build-release.mjs --out <Release 目錄>
node tools/build-release.mjs --out <Release 目錄> --check
```

Release 內含核心 tgz、`opencode/`、`codex/`、`claude/`、`dsh-plugin/`、`hermes/`、`pi/`、zip、`manifest.json`、`checksums.sha256`、安裝腳本與本設計 HTML。

## 已驗證與未驗證

已在本機自動化測試（`npm test`）：

- profile 選擇與模型偏好、preflight 判斷、probe 對 mock Armor API 的能力量測；
- brief 對 new／needs-check／check-failed／check-passed 專案的判斷；
- 六個宿主 adapter（含 Claude Code）的檔案產生、JSON 合併、fragment fallback、備份與 rollback；
- Release 建置器、各宿主 zip、核心 tgz、manifest、checksums 與 `--check` 驗證；
- bridge 的請求轉換、串流事件、function/custom tool 呼叫與 HTTP 端點（對 mock upstream）；
- CLI 版本、hosts、brief、context set/show、status-update、install dry run、錯誤退出碼；
- ASUS／非 ASUS 硬體辨識、Armor API 端點辨識，以及 preflight／probe／install 的相容性、智財授權範圍與 cloud／ASUS GPU 提示；
- 128K → 100K（102400）壓縮門檻與 `status-update.md` 的管理區塊刷新、agent 區塊保留；
- llama.cpp `/props` 的 context 偵測與回退、profile 取樣與 thinking 開關在 OpenCode／Pi／DSH／Hermes／Codex bridge 的輸出、probe 的 prompt 速度／prefix cache／工具迴圈／工具穩定度／thinking 檢查（對 mock llama.cpp）、bridge 的 `<think>` 去除與文字型工具呼叫修復、Claude `--local` 設定層與 rollback、persona／入口技能 token 上限。

**尚未驗證（需要你的實機）**：

- 真實 Armor EdgeAI + Qwen 4／Qwen 3.8 27B／Qwen 3.6 35B-A3B 的 probe、記憶體、tok/s 與 128K 壓力測試；
- 真實 OpenCode、Codex、Claude Code、DeepSeek Harness、Hermes、Pi 載入 preset 後的新 session onboarding、context 詢問與端到端遊戲流程；
- 真實宿主是否能可靠辨識目前使用 cloud LLM；目前以 preflight 推論加上 `--provider` 明確標示處理；
- Claude Code 實際載入 plugin／marketplace、DSH 實際以 `dsh plugin add` 安裝 plugin bundle；目前僅做檔案與契約測試；
- Codex 經 `rog-mp bridge` 對真實 Armor 的完整工具呼叫與 reasoning 行為；
- QR code × Armor Edge AI 運動分析（尚無 API 規格，Release 只含規劃說明）；
- Armor EdgeAI 是否開放 llama.cpp `/props` 與 `timings`、`enable_thinking` 是否生效、各宿主是否真的轉送取樣欄位；Claude Code 本地模式對 Armor `/anthropic` 的實際表現；
- 宿主設定格式依 2026-12 的官方文件（OpenCode V2、Codex profile 檔、Pi models.json、Hermes config.yaml、Claude Code settings）調整，宿主改版後請重跑 dry run。

實機評測方式見 `evals/cases.json` 與 `evals/rubric.md`，硬體細節見 `docs/hardware.md`。

## 開發與測試

```text
npm test
npm run pack:check
```

目錄：

```text
bin/rog-mp.mjs        CLI 入口
src/                  preflight、probe、brief、budget、context-plan、status-update、install、hosts、bridge、llamacpp
core/                 persona、入口技能、commands（含 rog-ideas）
profiles/             三個硬體 profile
evals/                固定評測題目與 rubric
docs/                 硬體、宿主、安全、架構、評測文件
test/                 node:test 測試
```
