---
name: validate-spec
description: Turn a feature request into a testable spec with REQ IDs and acceptance criteria, and trace requirements to tests. Use when starting a new feature, when requirements are vague, when asked to "validate", "write a spec", "acceptance criteria", or when vvkit trace reports uncovered requirements.
---

# Spec-driven validation

1. Create or update `specs/<feature>.md` using this template:

   ## REQ-001: <short title>
   **Why:** <user value>
   **Acceptance:**
   - Given <context>, when <action>, then <observable outcome>
   - Given ..., when <invalid input>, then <specific error>
   **Out of scope:** <explicit non-goals>

2. Rules for good requirements: observable, testable, one behavior each, numbers instead of
   adjectives ("< 200 ms p95", not "fast"), error behavior defined.
3. Ask the user to confirm the spec before implementing anything non-trivial.
4. For every acceptance line, create a test tagged `@req REQ-###` (and `@acceptance`).
5. Run `vvkit trace --format agent`; there must be no uncovered or orphaned requirements.
   If the installed vvkit has no `trace` command yet, list each REQ ID with the tests that cover it.
