---
description: Show the requirement → test traceability matrix
---
Run `vvkit trace --format md` and present the matrix. Highlight uncovered and orphaned requirements.
If the installed vvkit has no `trace` command yet, say so, then build the matrix by hand: collect
`REQ-###` IDs from `specs/**/*.md` and find tests tagged `@req REQ-###`.
