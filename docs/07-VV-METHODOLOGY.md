# 07 — V&V Methodology

## 1. Definitions

| | Question | Evidence in vvkit |
|---|---|---|
| **Verification** | Did we build it **right**? (matches its spec, no defects) | lint, types, tests, coverage, mutation, security, AI guards |
| **Validation** | Did we build the **right thing**? (meets the real need) | spec with REQ IDs, acceptance tests, traceability, human confirmation, spec-review |

AI agents are good at verification **theater** (green checkmarks) and weak at validation (they'll build the wrong thing confidently). vvkit attacks both.

## 2. The evidence chain

```
Need ──► Spec (REQ-###, Given/When/Then) ──► Acceptance tests (@req) ──► Code
  ▲            │ human confirms                    │ must fail first        │
  │            ▼                                   ▼                        ▼
  └──── Validation evidence: trace matrix ◄── test results ◄── mutation proves tests are strong
```

A change is **accepted** only if every link exists:
1. Each in-scope requirement has an ID and observable acceptance criteria.
2. Each criterion has at least one test tagged with that ID.
3. The tests failed before the change (red) and pass after (green), which the agent records.
4. Mutation score on changed lines meets the gate, so the tests can actually detect bugs.
5. Static, security and AI-guard gates pass.
6. An independent reviewer (verifier agent, then human or CI) signs off.

## 3. Spec format (`specs/*.md`)

```markdown
# Feature: Order discounts

## REQ-014: Bulk discount
**Why:** Wholesale customers get 10% off large orders.
**Acceptance:**
- Given an order with quantity >= 100, when total is computed, then a 10% discount is applied.
- Given quantity = 99, when total is computed, then no discount is applied.
- Given quantity <= 0, when total is computed, then a ValidationError("quantity") is thrown.
**Out of scope:** stacking with coupon codes.
```

Test tagging (any language, via a comment or the test name):

```ts
// @req REQ-014
it('applies 10% at exactly 100 units', () => { expect(total({ qty: 100, unit: 10 })).toBe(900); });
```

```python
@pytest.mark.req("REQ-014")
def test_no_discount_at_99(): assert total(qty=99, unit=10) == 990
```

## 4. Traceability engine (`vvkit trace`)

1. Parse spec files → `{ id, title, acceptance[], file, line }`.
2. Scan tests (tree-sitter) → `{ testName, file, line, reqIds[] }` from comments, decorators, or names.
3. Join with the latest test results (JUnit) → status per test.
4. Output the matrix:

| REQ | Title | Tests | Status |
|---|---|---|---|
| REQ-014 | Bulk discount | 3 | ✅ all pass |
| REQ-015 | Free shipping | 0 | ❌ uncovered |
| — | (orphan) `@req REQ-099` | 1 | ⚠️ unknown REQ |

5. "In scope" = REQs whose spec section changed or that are mentioned in the commit/PR, or all REQs with `--all`.

## 5. Why each technique matters for AI code

| Technique | AI failure it catches |
|---|---|
| Spec-first + human confirmation | Building the wrong thing; silently "interpreting" vague asks |
| Red-then-green | Tests written after code that just mirror the code |
| Mutation testing | Tests with no real assertions, or assertions on the wrong thing |
| Property-based testing | Happy-path-only implementations; missed boundaries |
| Diff coverage | New branches nobody executes |
| Type checking | Hallucinated methods, fields, signatures |
| Hallucinated-import check | Invented packages (also a supply-chain risk) |
| Test-tamper guards | "Fixing" failures by editing tests or gates |
| Independent verifier | The author grading its own work |
| CI gate | Everything above being skipped locally |

## 6. Levels of assurance (choose per project)

| Level | For | Required |
|---|---|---|
| **L1 Basic** | Prototypes, scripts | fast profile + tests pass + AI guards |
| **L2 Standard** | Normal products | L1 + diff coverage ≥ 80 + mutation ≥ 60 + secrets + verifier review |
| **L3 High** | Fintech, trading, health, auth, payments | L2 + mutation ≥ 80 + traceability 100% + SAST/deps clean + property tests for core logic + human sign-off on spec + 2nd reviewer |

Set it in config: `assurance: L3` (it expands to the matching gates).

## 7. Human-in-the-loop points

vvkit doesn't replace humans; it points them at the decisions that matter:
1. **Confirm the spec** (validation can't be automated away).
2. **Approve gate exceptions** (protected files, baselines, equivalent mutants).
3. **Review `NEEDS-HUMAN`** verdicts from the verifier.
4. **Merge** (CI report attached to the PR).
