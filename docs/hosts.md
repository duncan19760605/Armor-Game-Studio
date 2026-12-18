# Host adapters

Config formats were checked against each host's official documentation in December 2026: OpenCode V2 config (`providers`, `package`, `settings.baseURL`, model `body`, list-form `permissions`), Codex config reference (profile files `$CODEX_HOME/<name>.config.toml`, `wire_api = "responses"` only), Pi `models.json` (`samplingParams`, `compat.thinkingFormat`), Hermes `config.yaml` (`model.provider: custom`, `context_length`), and Claude Code settings (`env`, `--settings`, `ANTHROPIC_DEFAULT_*_MODEL`). The DSH fragment uses Pi's model fields because its `llm-pi-ai` provider is built on pi-ai; check it against your DSH version.

Every adapter carries the profile's Qwen sampling and thinking switch where the host has a place for it (see `docs/hardware.md`).

Run `rog-mp install --host <host> --model <Armor model ID> --project <workspace> --apply`. Without `--apply` it only prints the plan. Every applied install backs up touched files and can be reverted with `rog-mp rollback --host <host>`.

| Host | Scopes | Default connection | MCP |
|---|---|---|---|
| OpenCode | direct `/v1/chat/completions` | Armor `:2918/v1` | optional, 8-tool allowlist |
| Codex | Responses API via bridge | `rog-mp bridge` `:2919/v1` | optional, 8-tool allowlist |
| Claude Code | no model change by default; `--local` adds an opt-in settings layer for Armor `/anthropic` | not changed unless `claude --settings` loads the local layer | optional fragment only with `--with-mcp` |
| DeepSeek Harness | `openai-completions` provider fragment + bundled DSH plugin package in Release | Armor `:2918/v1` | optional fragment |
| Hermes | custom OpenAI-compatible model | Armor `:2918/v1` | optional |
| Pi Agent | direct `/v1/chat/completions` | Armor `:2918/v1` | optional, version-dependent |

## OpenCode

Files under `~/.config/opencode/`:

- `skills/rog-motionpad/SKILL.md`
- `agents/rog-motionpad.md`: primary agent with model `armor/qwen-local`, 24-step cap, and permissions.
- `commands/rog-start.md`, `rog-resume.md`, `rog-check.md`, `rog-export.md`, `rog-ideas.md`.
- `opencode.json` (or existing plain-JSON `opencode.jsonc`): merges `providers.armor`, sets `default_agent` only when absent, and adds `mcp.motionpad-studio` only with `--with-mcp`. The model entry's `body` (merged into every request) carries the Qwen sampling, `chat_template_kwargs.enable_thinking`, and `parallel_tool_calls: false`; agent-level `request.body` is not sent by OpenCode V2, so sampling lives on the model.

If the existing config has comments or is not plain JSON, it is not rewritten. The installer writes `rog-motionpad.fragment.jsonc`; merge the `providers.armor` block by hand.

Permissions put a broad `ask` first, allow normal read/edit/skill and `mpstudio`/`rog-mp`/`git` shell commands, then deny as the last matching rules: key folder reads and edits, author-key file names, `mpstudio key *`, `mpstudio.cmd key *`, web fetch/search, and subagents. Review the agent file before relying on it; host versions can change permission action names.

## Pi Agent

Files under `~/.pi/agent/`:

- `skills/rog-motionpad/SKILL.md`
- `prompts/rog-*.md`
- `models.json`: merges `providers.armor` with `api: "openai-completions"`, `compat.supportsDeveloperRole: false`, `compat.supportsReasoningEffort: false`, `compat.maxTokensField: "max_tokens"`, zero cost, text+image input, context and max tokens from the profile. The model has `samplingParams`; a thinking profile sets `reasoning: true`, `compat.thinkingFormat: "qwen-chat-template"`, and `samplingParamsByThinkingLevel.off`, while the edge profile sends `chat_template_kwargs.enable_thinking: false` in `samplingParams`. `$schema` is added for editor validation.
- `mcp.json` only with `--with-mcp` (stdio server with `--root` and `--disable`).

If `models.json` or `mcp.json` is not plain JSON, a fragment is written instead. MCP loading in Pi has changed across versions; CLI-first does not depend on it.

## Claude Code

The installer writes user-level files under `~/.claude/`:

- `skills/rog-motionpad/SKILL.md`
- `commands/rog-*.md`
- `agents/rog-motionpad.md` (persona; `model: inherit`)
- optional `rog-motionpad.mcp.fragment.json` only with `--with-mcp`

The Release package `claude/` is also a local marketplace: `.claude-plugin/marketplace.json` points at `./plugin`, which contains `.claude-plugin/plugin.json`, skills, commands, and agents. Use `claude --plugin-dir <Release>/claude/plugin` or add the local marketplace. Claude Code manages its own model provider; by default the preset never changes Claude sign-in or model settings. If Claude is on a cloud LLM, preflight / the entry skill surfaces the ASUS GPU Armor Edge AI notice. Existing `~/.claude/settings.json` is left untouched.

Local mode (`--local`) also writes `~/.claude/rog-motionpad/settings.local-armor.json`: `model` plus an `env` block with `ANTHROPIC_BASE_URL=http://127.0.0.1:2918/anthropic`, `ANTHROPIC_AUTH_TOKEN` (a loopback placeholder; set a real LAN key in the shell instead), `ANTHROPIC_MODEL` and `ANTHROPIC_DEFAULT_HAIKU/SONNET/OPUS_MODEL` set to the Armor model, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, and `API_TIMEOUT_MS=600000`. Start with `claude --settings <that file>`; the command-line layer sits above user settings and applies to that session only. Claude Code's own system prompt and tools are large, so prefer a 64K+ context, and check the probe's tool loop first. A custom base URL disables Remote Control. The file is in the install manifest, so `rog-mp rollback --host claude` removes it.

## Hermes

Files under `~/.hermes/`:

- `skills/rog-motionpad/SKILL.md`
- `rog-motionpad/persona.md`
- `rog-motionpad/config.fragment.yaml`: `model` block with `provider: "custom"`, `base_url`, `key_env`, and `context_length`, plus `mcp_servers` only with `--with-mcp`. Hermes documents no per-model sampling setting, so the server's sampling applies. A native Windows Hermes keeps its home in `%LOCALAPPDATA%\hermes`; copy the files there if that is your install.

When no `config.yaml` exists, it is created from the fragment and the persona is written to `SOUL.md`. When `config.yaml` exists, it and `SOUL.md` are left untouched; merge the fragment's `model` block by hand. Only one top-level `model:` key may exist.

Keep auxiliary vision/compression models disabled on 32 GB machines. CLI-first use needs no MCP.

## DeepSeek Harness

Files under `~/.dsh/`:

- `skills/rog-motionpad/SKILL.md`
- `rog-motionpad/persona.md`
- `rog-motionpad/settings.fragment.yaml`: `llm-pi-ai.providers.armor` with `api: openai-completions`, `baseURL`, `apiKeyEnv`, model `id`, context and max tokens, and the same `reasoning` / `samplingParams` / `compat` fields as the Pi adapter.
- `rog-motionpad/mcp.fragment.json` only with `--with-mcp`.
- `rog-motionpad/README.md`: merge instructions.

DSH configuration and plugin manifests vary by version, so the installer never rewrites DSH settings. Make the skill visible through DSH's skill/plugin discovery, merge the fragments, and enforce hard restrictions (key files, uploads, path confinement) in a DSH plugin or runtime policy rather than relying on skill text.

The Release package `dsh-plugin/` follows the DSH plugin-bundle contract: `package.json` declares `dsh.bundle.patch` (`./cordis.patch.yml`), the patch inserts the inert `asus-rog-motionpad-bundle` plugin row, and `index.js` exports `name` and `apply`. The package bundles the entry skill, persona, `settings.fragment.yaml`, and optional `mcp.optional.json`. Install with `dsh plugin --profile web add <path>` on a matching DSH version, then expose the skill and merge the model fragment. This package structure is tested statically; live loading in DSH has not been verified here.

## Codex

Files:

- `~/.agents/skills/rog-motionpad/SKILL.md` (user-scope skill discovery).
- `~/.codex/prompts/rog-*.md`.
- `~/.codex/rog-motionpad.config.toml`: a self-contained profile file (model, provider table, context, compaction limit, optional MCP) selected with `codex --profile rog-motionpad`.
- `~/.codex/rog-motionpad/config.toml` and `config.fragment.toml`: the same settings as a fragment, including a `[profiles.rog-motionpad]` table for Codex versions that still read profile tables.
- `~/.codex/config.toml` only when it did not exist.

The config uses the Responses wire API against the bridge (the only wire API current Codex supports), keeps `skills.include_instructions = true`, sets context and compaction thresholds, and adds an MCP table only with `--with-mcp`. The bridge adds the profile's sampling, thinking switch, and `parallel_tool_calls: false` when Codex leaves them unset, strips `<think>` blocks, and turns text-written `<tool_call>` replies into function calls when the name matches a tool in that request. MCP gets the 8-tool allowlist, `tool_timeout_sec = 300`, and prompt approval mode.

When `~/.codex/config.toml` already exists it is left untouched; run `codex --profile rog-motionpad` (profile file) or merge the fragment on an older Codex. Project-level Codex config cannot override model providers.

Start `rog-mp bridge` before Codex. The bridge is experimental; test tool calls against your Codex version.

## Fragments and version drift

Adapters target the documentation available at implementation time. Hosts change config schemas. After a host upgrade, rerun install in dry-run mode and check that the planned files and merge behavior still match. Do not let an installer overwrite a config it cannot parse.
