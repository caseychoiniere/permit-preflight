# Investigation: intermittent failures of the live `dependency-failure` integration test

**Status (2026-12-11)**: INVESTIGATED; **not classified as resolved** (founder directive item 5). One genuine application gap found and fixed; the remaining intermittent failures are explained only as a class, with a capture mechanism in place. No assertion was weakened, skipped or removed.

## Observed failures
| # | When | Case | Symptom | Evidence |
|---|---|---|---|---|
| F1 | full live suite at `7bb8db9` | `adu-attached` with landmarks failing | job `FAILED` instead of COMPLETE | Logged `JOB_FAILED: "Seattle's zoning data could not be read while the ADU screening was being prepared"` — the Seattle zoning service failed in that run, not the injected landmarks source |
| F2 | single-file rerun right after | `shed` with building outlines failing | the sentence "Lot coverage could not be estimated for this shed" absent from web and PDF | no further evidence captured |
| F3 | second of two single-file reruns | same as F2 | same | no further evidence captured |
Not reproduced: 8 of 8 isolated full-file runs in a separate worktree (`flake-loop` log), 4 of 4 `-t shed` reruns, 3 further full-file reruns.

## Hypotheses against the founder's list
- **Live dependency failure (F1)** — CONFIRMED for F1. The application behaved correctly under the founder-approved policy (zoning unreadable after payment → fail and refund). The test's retry of a FAILED non-zoning case now absorbs this class; the retry is only for jobs that fail while the *injected* source is not zoning, and the assertion about the outcome is unchanged.
- **Incorrect application failure handling (F2/F3)** — CONFIRMED as a real gap, not necessarily the cause. Writing a deterministic reproduction (`tests/regulatory-rules-engine/shed-coverage-failure-handling.test.ts`) showed that with the complete ACTIVE shed rule set the disclosure is always produced, but when the ACTIVE lot-coverage rule set is **incomplete** the lot-coverage block vanished with neither a finding nor an "uncovered constraint" entry — the exact silence the matrix exists to forbid (and reviewer round-3 finding "live-fixes 8"). Fixed in `evaluate.ts`: an NR shed with an incomplete coverage rule set now reports "lot coverage" as an uncovered constraint. This is the only mechanism found that makes the disclosure absent while outlines fail; it requires the ACTIVE rules read at generation time to lack a coverage row.
- **Shared state / test isolation** — POSSIBLE for F2/F3. The integration tests share one Neon database, and some (governance, rule-lifecycle, data-source-health fixtures) mutate shared rows. Vitest runs files serially within one process (`fileParallelism: false`) but nothing prevents two vitest processes (e.g. a background full run plus a single-file run, which is exactly what happened around F1–F3) from interleaving. The governance tests insert ACTIVE rows only for project type `"test"`, so they cannot themselves hide a shed coverage row; no mechanism by which another process makes a shed coverage row non-ACTIVE was found. **Not proven.**
- **Application nondeterminism, inconsistent upstream data, incorrect test assumptions** — none found: the evaluator is pure (20 repeated deterministic runs identical); the sources are only observed through the injected fetch.

## What is now in place
1. The application gap above is fixed with tests (`shed-coverage-failure-handling.test.ts`, updated `evaluate.test.ts`, `accessory-candidates.test.ts`).
2. The matrix test prints the findings and the uncovered constraint types on any missing-phrase failure, and retries only a job that FAILED while a non-zoning source was the injected one. The next occurrence will say whether the coverage block, the rule set or a live source was at fault.
3. Rule: **do not run two vitest processes against the shared database at once** (recorded in `aidlc-state.md`).

## Classification
External dependency instability (F1) is distinct from application correctness (the gap found and fixed). F2/F3 remain **unexplained intermittent failures** until one is captured with the new diagnostics or the suite runs N consecutive times without one; they are not declared resolved because later reruns passed.
