# Evaluation and release checks

## Automated tests

```text
npm test
npm run pack:check
```

The automated suite uses mock Armor and mock upstream servers. It verifies preset logic, generated host files, backup/rollback, CLI behavior, and bridge translation. It does not prove a real host or model works.

## Live evaluation

Use `evals/cases.json` and `evals/rubric.md` on the target ASUS machine. For each host and each model profile:

1. Start Armor EdgeAI, load the model, and run `rog-mp preflight --json` and `rog-mp probe --stress-context <context> --tool-trials 5 --json`. Keep the probe report; record `measured.promptTokensPerSecond`, `measured.prefixCacheReuse`, `checks.toolLoop`, `checks.toolReliability`, and `capabilities.thinkingControllable`.
2. Install the adapter into a test home (or the real home after a dry run) and restart the host.
3. Run each eval case in a clean workspace. Record tool calls, failures, context compaction, time, and measured tok/s.
4. Complete the rubric; do not publish "ready" claims for a host or model until the export protocol case passes.

## Release gates

- `npm test` passes.
- `python3 tools/check-public.py` passes in the MotionPad Studio repository that contains this preset (no local paths, secrets, or disallowed frequency details).
- `UPSTREAM.json`, `core/skills/rog-motionpad/SKILL.md`, and the preflight pin all name the same Studio version.
- Host adapter dry run shows only expected files.
- Live evaluation passes the rubric gates for the hosts listed as supported in the release notes. Mark any host that was only tested with mocks as experimental.

## Known unverified items at version 0.4.0

- Live Armor EdgeAI probe, speed, memory pressure, and 128K stress on 32 GB + 12 GB, 64 GB + 16 GB, and 128 GB + 24 GB hardware with Qwen 4 35B-A3B, Qwen 3.8 27B, and Qwen 3.6 35B-A3B.
- End-to-end use in OpenCode, Codex, Claude Code, DeepSeek Harness, Hermes, and Pi, including new-session onboarding, context confirmation, and `status-update.md` continuation.
- Live loading of the Claude Code plugin/marketplace and the DeepSeek Harness plugin bundle; both are statically/contract tested only.
- Reliable cloud-provider detection inside each host; the current implementation uses preflight inference plus explicit `--provider`.
- Codex through `rog-mp bridge` against real Armor and a real Codex version.
- Whether Armor EdgeAI exposes llama.cpp `GET /props` (context auto-detection) and returns llama.cpp `timings` (prompt speed and prefix-cache reuse in the probe); both fall back cleanly when absent.
- Qwen thinking control through `chat_template_kwargs.enable_thinking` on the Armor build, and whether each host actually forwards the sampling fields (OpenCode `body`, Pi/DSH `samplingParams`).
- Claude Code local mode (`--local`) against Armor's `/anthropic` endpoint, including how much of a 32K context Claude Code's own prompt and tools use.
- Bridge recovery of text-written tool calls in streaming mode handles a reply that starts with `<tool_call>`; a call written after leading prose is recovered only in non-streaming replies.
- QR code × Armor Edge AI exercise analysis (no API specification yet; Release contains roadmap wording only).
