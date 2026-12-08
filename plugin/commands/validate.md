---
description: Validate the change against the spec (requirements → tests → behavior)
---
Use the validate-spec skill. List the requirements in scope and the tests that cover them
(run `vvkit trace --format agent` if the installed vvkit has it). Write the missing acceptance
tests FIRST (they must fail), then implement until they pass. Finish with the verifier subagent.
