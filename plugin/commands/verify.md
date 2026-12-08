---
description: Run verification on the current changes and fix until all gates pass
argument-hint: "[profile: fast|standard|full]"
---
Profile: $ARGUMENTS (use `standard` if no profile was given).

1. Run `vvkit check --profile <profile> --format agent`.
2. If it fails, fix the findings in order. Never weaken tests, add suppressions, or edit protected files.
3. Re-run until it passes (max 5 iterations), then delegate to the `verifier` subagent for an independent review.
4. Report: final vvkit summary + verifier verdict + anything needing a human decision.
