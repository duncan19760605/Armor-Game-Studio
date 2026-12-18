---
description: Run the MotionPad gate and report only quoted results
---

Load the `rog-motionpad` skill. Read `mpstudio skill playtest-and-check` and follow it. Run `mpstudio check . --json`, read the report, and inspect the saved screenshots with the model's vision capability. Report the exact PASS or the top failure codes with their `next` lines. If sound is present, run `mpstudio check . --session-audio` as the skill requires. Update `status-update.md` and run `rog-mp status-update .` after the check. Do not call the game ready until the gate passes; say what is not verified: no real mat and no phone.
