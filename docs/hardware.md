# Hardware, models, and context

## Approved models and profile order

The approved model families for this preset are **Qwen 4 35B-A3B**, **Qwen 3.8 27B**, and **Qwen 3.6 35B-A3B**.

| Profile | Hardware | Model preference order | Start context |
|---|---|---|---|
| `edge-32g-12g` | 32 GB RAM + 12 GB VRAM | Qwen 3.6 35B-A3B → Qwen 3.8 27B → Qwen 4 35B-A3B (flagged for memory pressure) | 32K |
| `full-64g-16g` | 64 GB RAM + 16 GB VRAM | Qwen 4 35B-A3B → Qwen 3.8 27B → Qwen 3.6 35B-A3B | 64K |
| `workstation-128g-24g` | 128 GB RAM + 24 GB VRAM | Qwen 4 35B-A3B → Qwen 3.8 27B → Qwen 3.6 35B-A3B | 128K |

Availability, quantisation, and file size depend on the installed Armor EdgeAI build. Confirm the exact model ID in Armor's API configuration page and rely on the probe for memory and speed.

## Why 32 GB + 12 GB is its own tier

Armor EdgeAI's model catalogue (v0015, 2026-12-10) lists:

| Model in Armor catalogue | Quantisation and size | Vision component |
|---|---|---|
| Qwen4 35B-A3B Vision | GGUF `UD-Q4_K_M`, 35.2 GB | 899 MB |
| Qwen3.8 27B Vision | GGUF `UD-Q4_K_M`, 16.5 GB | 928 MB |
| Qwen3.6 35B-A3B | GGUF `UD-Q4_K_M`, 22.1 GB | 899 MB |
| Qwen3.6 27B Vision | GGUF `UD-Q4_K_XL`, 17.6 GB | 928 MB |

A 32 GB RAM + 12 GB VRAM machine has 44 GB of nominal memory, but the Qwen 4 weights plus vision encoder alone are about 36.1 GB. Windows, Armor EdgeAI, compute buffers, and KV cache still need room. The model can only run while keeping a large part on CPU, and 128K context with 30–60 tok/s cannot be assumed. Qwen 4 remains selectable on the edge profile, but `avoidByDefault` attaches a memory-pressure warning in probe and install output.

Installed "64 GB" and "24 GB" hardware often reports slightly less after firmware reservation and GiB conversion; the profile fit check allows 1.5 GB RAM and 0.6 GB VRAM tolerance.

## Confirming the real context

`/v1/models` is not a reliable source for the context Armor EdgeAI has actually loaded (llama.cpp reports only the training context there). Preflight therefore tries llama.cpp's `GET /props` (`default_generation_settings.n_ctx`, `total_slots`). When it answers, `context.detectedContextTokens` is set and the agent records it with `rog-mp context set --detected --project .` after telling the person. When it does not, the agent asks the person for the current context (for example 32K, 64K, or 128K) and records it with:

```text
rog-mp context set 131072 --project . --model <model ID>
```

If the person does not know, `--unconfirmed` records the profile starting value and marks it unconfirmed. The plan compacts at 25/32 of the context:

| Context | Compact at | Task slice target | Reserve |
|---|---|---|---|
| 32K (32768) | 25600 | 12800 | 7168 |
| 64K (65536) | 51200 | 25600 | 14336 |
| 128K (131072) | 102400 | 51200 | 28672 |

Task slice target is half of the compaction threshold. The rules are: one phase or skill at a time, long tool output on disk, `status-update.md` before compaction and session end, and resume from `rog-mp brief .` plus `status-update.md`.

## What preflight checks

`rog-mp preflight` checks without starting any game:

- Node.js 24 or newer.
- MotionPad Studio installed and equal to the preset's pinned version.
- Chrome/Chromium found, or `MPSTUDIO_BROWSER` set.
- Total RAM and NVIDIA VRAM from `nvidia-smi`.
- Armor `/v1/models` reachable at the configured base URL.
- A model selected by `--model`, `ROG_ARMOR_MODEL`, or profile preference order.
- Whether the current project has a context plan.
- Device and endpoint compatibility, plus licence-scope and cloud/ASUS GPU notices.
- llama.cpp `GET /props` when available: loaded context, slot count, whether the chat template handles tools and thinking, vision. A recorded context larger than the loaded one, or more than one slot, is reported in `next`.
- The profile's inference settings (thinking on/off and sampling).

Preflight does not call a model and does not prove tool calling, vision, or speed. Run `rog-mp probe` once per model and after any Armor/model update.

## What probe measures

`rog-mp probe` performs independent requests:

1. Non-streaming chat.
2. Streaming chat with sequential output; records first-token latency and tokens/s from usage when provided, otherwise labels the estimate.
3. Function tool call (`motionpad_probe` with an integer argument) and validates the returned JSON arguments.
4. Inline 1×1 PNG vision input and requires a non-empty reply.
5. `reasoning_effort: "low"` acceptance (reported, not required for readiness).
6. Tool reliability: `--tool-trials N` (default 3) repeats the tool call and reports the success rate and how many calls came back as text (`<tool_call>` in the content) instead of structured `tool_calls`.
7. Tool loop: the model calls the tool, receives a `role: tool` result, and must quote it. This is the round trip every coding-agent host depends on.
8. Prompt cache: a fixed ~4K-token prefix sent twice with `cache_prompt: true`. Reports prompt-processing speed from llama.cpp `timings.prompt_per_second` (estimated from usage when absent) and whether the second request reused the cached prefix (`cache_n`). `--cache-prefix 0` skips it.
9. Thinking: whether the model thinks by default (`reasoning_content` or `<think>`) and whether `chat_template_kwargs.enable_thinking=false` turns it off.
10. Optional `--stress-context N`: sends roughly `N × 4` characters of filler and asks for a one-word reply. Off by default because on a 32 GB machine it can trigger heavy paging.

Every probe request runs in the profile's thinking mode (override with `--thinking on|off`); with thinking on, token allowances are raised so thinking does not crowd out the answer.

Readiness:

- `ready`: chat + streaming + tool calling + tool loop.
- `designReviewReady`: `ready` + vision.
- `verifiedContext`: stress value if the stress request passed, otherwise the profile starting context.

## Armor EdgeAI API reference

Official API page: https://armor-edgeai.com/api/

- Loopback: `http://127.0.0.1:2918`; OpenAI-compatible `/v1/chat/completions` (SSE), Anthropic-compatible `/anthropic/v1`, and `/v1/mcp` for OCR/speech transcription.
- Same-machine callers may use any non-empty API key; LAN mode requires an `armor_sk_` key and should only be enabled on trusted networks.
- The preset uses `/v1`; Codex reaches it through `rog-mp bridge`; `/v1/mcp` is not the Studio MCP used by this preset. Armor's API has no token billing or rate plan; hardware is the limit, and the Armor EULA/AUP still apply.

## Device, endpoint, and provider compatibility

`detectDevice()` reads the vendor (Windows CIM, Linux DMI, or macOS model) and `recognizeArmorApi()` accepts only the documented loopback endpoint `http://127.0.0.1:2918/v1`. Compatibility data now carries:

- `optimizedForAsus`: ASUS device and recognized Armor endpoint.
- `licensedUseNotice`: shown for a non-Armor endpoint or `--provider other-edge`; states that the Game Agent is provided under an intellectual-property collaboration with Genius Holding (薩摩亞商傑尼斯, Samoa) and that Genius Holding currently only agrees to ASUS using it for development.
- `cloudSavingsNotice`: shown when a cloud LLM API is reported (`--provider cloud`), or when no usable Armor API is detected; mentions that ASUS GPU laptops and desktops include Armor Edge AI and can reduce token spend.
- `notices`: all applicable non-ASUS, licence-scope, and cloud/ASUS GPU messages in order.

`ready` and `optimizedForAsus` are separate. Provider detection is best-effort; when the host's provider cannot be observed, the agent uses conditional wording and the person can pass `--provider`.

## Inference settings per profile

| Profile | Thinking | Sampling sent with every request |
|---|---|---|
| `edge-32g-12g` | off | temperature 0.7, top_p 0.8, top_k 20, min_p 0, presence_penalty 1 |
| `full-64g-16g` | on | temperature 0.6, top_p 0.95, top_k 20, min_p 0, presence_penalty 1 (off-level: 0.7 / 0.8) |
| `workstation-128g-24g` | on | same as full |

The values follow the Qwen model card; llama-server's own defaults (temp 0.8, top_k 40, min_p 0.05) differ. Thinking stays off on 32 GB because thinking tokens count against a 32K context on every turn. Change a profile's `thinking` or `sampling` in `profiles/*.json`, then rerun install.

## Practical operating rules

- Treat the recorded context as the installed context; raise it only after a passing stress probe.
- Do not present 128K, 30–60 tok/s, or Qwen 4 as achieved on 32 GB + 12 GB without numbers from that machine.
- If Armor is updated and the model list changes, rerun preflight and probe; do not edit model IDs blindly.
- On 32 GB machines, keep Hermes auxiliary vision/compression models off and avoid running other local model servers at the same time.
