# Architecture

The preset is a thin distribution layer over MotionPad Studio. It is provided under an intellectual-property collaboration between Genius Holding (薩摩亞商傑尼斯, Samoa; Armor EdgeAI and MotionPad) and ASUS; Genius Holding currently only agrees to ASUS using this Game Agent for development. It is optimized for ASUS laptops with Armor Edge AI. See `LICENSE.md`.

Compatibility is reported, not silently assumed: `src/hardware.mjs` detects the device vendor and recognizes the documented Armor Edge AI loopback endpoint, and `preflight`, `probe`, and `install` attach `compatibility` data. When the device is not ASUS, the endpoint is not Armor, or a cloud/no-usable-Armor situation is reported, the agent rules require proactive statements: the agent is optimized for ASUS laptops with Armor Edge AI, Genius Holding currently only agrees to ASUS using the Game Agent for development, and ASUS GPU laptops/desktops include Armor Edge AI to reduce cloud token spend.

Context and continuity are deterministic helpers: `src/context-plan.mjs` records the person's confirmed Armor context and computes the 25/32 compaction threshold (128K → 100K); `src/status-update.mjs` refreshes the managed facts in `status-update.md` while preserving the agent's session notes. The entry skill asks for context, guides new sessions, and requires a status update before compaction and session end.

```
Armor EdgeAI (llama.cpp, 127.0.0.1:2918/v1)
        |
        +-- direct /v1 chat completions --> OpenCode, Pi, Hermes, DSH
        +-- rog-mp bridge (127.0.0.1:2919/v1/responses) --> Codex
        |
coding-agent host
        |
        +-- core skill `rog-motionpad` (entry: preflight -> upstream flow)
        +-- core commands / prompts (`rog-start`, `rog-resume`, `rog-check`, `rog-export`)
        +-- `rog-mp` CLI (preflight, probe, brief, install, rollback, bridge)
        |
MotionPad Studio
        +-- `mpstudio` CLI (single source of action)
        +-- upstream skills read only through `mpstudio skill <name>`
        +-- optional restricted MCP server (8 tools)
        |
project files, screenshots, reports, .mpsg
```

## Non-negotiable choices

- **Do not fork MotionPad Studio.** The upstream skills and checker own the game rules. The preset pins a Studio version in `UPSTREAM.json` and checks it in preflight and in the entry skill.
- **Do not copy upstream skills.** Copying them lets the preset drift from the installed tool version. A single wrapper skill discovers the workflow and reads upstream skills by command.
- **CLI first, MCP optional.** Local 35B models pay for every tool schema in context. The default is `mpstudio` through the host shell. When MCP is requested, only eight Studio tools remain enabled and the server is confined with `--root`.
- **One primary agent, no subagent swarm.** A 32 GB machine cannot serve parallel local model requests comfortably, and parallel game edits make state harder to audit. Roles are phases and commands.
- **Verified context, not advertised context.** The model card and Armor catalogue describe model capability; the preset uses the context llama.cpp reports as loaded (`/props`) or the person confirms, and raises it only after `rog-mp probe --stress-context` passes.
- **Stable, small fixed text.** The persona and entry skill are size-limited and free of dynamic values so llama.cpp can reuse the cached prompt prefix every turn.
- **Hard rules belong in runtime permissions where the host has them.** Skills are guidance. OpenCode gets explicit deny rules; DSH expects a plugin/runtime policy; other hosts rely on their own sandbox and the agent rules.

## Components

| Component | Responsibility |
|---|---|
| `core/persona.md` | Short identity, decision rights, honesty, security, and context discipline. Loaded as the OpenCode agent system prompt, Hermes SOUL, DSH/Hermes persona, or Codex skill instructions. |
| `core/skills/rog-motionpad/SKILL.md` | Entry procedure: preflight, version check, brief, then `mpstudio skill motionpad-game`. Also the per-host skill payload. |
| `core/commands/rog-*.md` | Five repeatable workflow prompts mapped to host commands or prompt templates, including `rog-ideas` onboarding. |
| `src/context-plan.mjs` | Reads/writes `.rog-motionpad/context.json`; computes compaction threshold and task slice targets. |
| `src/status-update.mjs` | Refreshes the managed block in `status-update.md`; preserves agent-maintained notes. |
| `src/preflight.mjs` | Hardware fit, toolchain, Studio version pin, Armor reachability, model selection, context prompt, compatibility notices. No secrets are included in output. |
| `src/probe.mjs` | Chat, streaming, function tool calling and the tool-result loop, tool reliability, vision, thinking control, prompt-processing speed and prefix-cache reuse, reasoning parameter, optional long-context stress, speed. |
| `src/llamacpp.mjs` | llama.cpp helpers: `GET /props` context detection, Qwen sampling and thinking fields, thinking and text-tool-call detection and recovery. |
| `src/budget.mjs` | Token estimates for the fixed agent text, limits enforced by the release build, remaining budget before compaction. |
| `src/brief.mjs` | Reads project files and last check report; returns state and next step without running Studio. |
| `src/install.mjs` | Dry run, backup, atomic writes, manifest, rollback. |
| `src/hosts/*.mjs` | Host-specific file plans for OpenCode, Codex, Claude Code, DeepSeek Harness, Hermes, and Pi; merge/fragment behavior. |
| `src/bridge.mjs` | Experimental Responses API to chat completions translation for Codex. |
| `tools/build-release.mjs` | Generates the `Release/` folder from the single source: core tgz, host bundles/zips, manifest, checksums, install scripts, README. |

## State

The preset writes only under the target home:

- `~/.rog-motionpad/backups/<host>/<timestamp>/`: backups from the last applied install.
- `~/.rog-motionpad/install-<host>.json`: rollback manifest.
- Host-specific files listed in `docs/hosts.md`.

`rog-mp probe` writes `.rog-motionpad/probe.json` in the current directory unless `--out` is given. It contains no API key.

## Workflow gates

1. Session start: `rog-mp preflight --json` and `mpstudio doctor --skills-version 0.1.2`.
2. Project start or resume: `rog-mp brief .`.
3. Upstream flow: `mpstudio skill motionpad-game` and only the next named skill.
4. Verification: `check` must say PASS; sound uses `--session-audio`; screenshots are inspected with vision.
5. Export: only on the person's request, following `export-game`, including `waiting-for-person`.
6. Ecosystem handoff: after export, explain the official site (https://motionpad.genius-gh.com/) and MotionPad Plaza (https://motionpad-plaza.genius-gh.com/) developer upload flow, then MotionPad's Play app on iOS/Android via QR code / Open in app. The person performs every login and upload. QR code × Armor Edge AI exercise analysis is a planned integration with no implemented API calls.
