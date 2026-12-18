# Security and privacy

## Secrets and keys

- The preset never asks for, reads, stores, or prints an Armor API key, a MotionPad author key, a backup, or a passphrase.
- On loopback, Armor accepts any non-empty API key. `ROG_ARMOR_API_KEY` defaults to `local`. A real `armor_sk_` LAN key must stay in the environment and out of project files, logs, and prompts.
- The MotionPad author key lives outside the project (default `~/.config/motionpad-studio`). Do not read or copy it.
- Studio opens a local page when a person is needed. The agent relays what the page asks and waits. It must not poll in a loop or ask the person to paste a secret into chat.
- `preflight`, `probe`, and `brief` output files contain no API key. The bridge forwards the incoming Authorization header or the environment default and does not log request headers or bodies.

## Licence scope and compatibility notices

- The preset is provided under an intellectual-property collaboration between Genius Holding (薩摩亞商傑尼斯, Samoa) and ASUS; Genius Holding currently only agrees to ASUS using this Game Agent for development. See `LICENSE.md`.
- When the endpoint is not Armor Edge AI, or `--provider other-edge` is passed, preflight, probe, and install surface the licence-scope notice.
- When a cloud LLM API is reported or no usable Armor API is detected, they surface the ASUS GPU laptop/desktop Armor Edge AI and token-savings notice. This is a conditional compatibility message, not a claim about the host's actual provider or billing.
- These notices are not technical licence enforcement.

## What the preset enforces

- Installers write only inside the target home directory and refuse adapter output outside it.
- Config files are written atomically. Existing files are backed up before overwrite. `rollback` restores the previous files from the manifest.
- Existing configs that cannot be parsed as plain JSON (or that are host YAML/TOML configs with uncertain merge rules) are left untouched; a fragment is written instead.
- The Studio-managed block in `AGENTS.md` (`<!-- motionpad:begin ... -->` to `<!-- motionpad:end -->`) is not touched.
- MCP is off by default. With `--with-mcp`, only `create, build, preview, playtest, check, status, export, handoff_status` remain enabled, and the server is confined with `--root <project>`.
- OpenCode gets permission rules that deny key-folder access, author-key filenames, `mpstudio key *`, web tools, and subagents.

## What the preset does not enforce

- Skill text is guidance, not a sandbox. Pi, Hermes, and Codex rely on the host's own approval/sandbox settings. DeepSeek Harness should use a plugin/runtime policy for hard restrictions.
- The bridge listens on loopback only when started through `rog-mp bridge` or with its default host. Anyone who can run code as the same user can call it, just like Armor's local API.
- An author key without a passphrase can be used by anything running as the user, including an agent, unless the host sandbox blocks it. The preset does not add a passphrase; the person may do that in Studio.
- The preset does not inspect or guarantee the security of a game project. MotionPad Studio's rule applies: a project is trusted input, and building it runs its scripts.

## Network

- Games must have no network, accounts, analytics, or telemetry. Studio's checker rejects external requests at runtime; the preset does not weaken that.
- The preset never uploads or publishes. Publishing stays with the person through their chosen service.
- The bridge and preflight talk only to the configured loopback Armor endpoint by default. Pointing them at a LAN endpoint is the operator's choice and should use a real Armor key.

## Trademarks and distribution

- Work may say it is compatible with MotionPad; the MotionPad licence does not grant the MotionPad name or the floor mat's patented sensing technology.
- ASUS and ROG names and marks need the appropriate permission before public distribution.
- Do not bundle Armor EdgeAI installers, model weights, activation serials, or licence keys in this preset.
