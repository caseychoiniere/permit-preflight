# Independent review record

Reviewer: `aidlc-reviewer` (`tools/aidlc-reviewer`), decisions recorded in `.ai/reviewer/decisions.jsonl`. An unsuccessful call is not a review and approves nothing.

## Pass 1: report correctness - decision db55d995-0540-4a78-9807-b151ca4f1849

Model `gpt-5.6-sol`; commit `f36f19d`; result **ESCALATE** (confidence 0.98, reserved to founder). Not approved.

| # | Severity | Finding | Resolution |
|---|---|---|---|
| 1 | MAJOR | Unretrieved critical-area maps still gave favorable density and coverage figures | Fixed: treated as unknown counted lot area |
| 2 | MAJOR | Deck coverage 50%/60% rested on a row that only says which decks count | Fixed: no deck percentage; the same unsupported 60% removed from ADU and garage sentences |
| 3 | MAJOR | "Possible, with constraints" reads as feasibility before fit is assessed; the 15/50/75% margins have no founder approval | **Open: founder decision** |
| 4 | MAJOR | Unsupported zoning produced "No major property-level obstacle was found" | Fixed |
| 5 | MAJOR | An unreadable rule vanished while the status stayed affirmative | Fixed: needs verification, and said |
| 6 | MAJOR | `ruleVersionsUsed` omitted rows that sentences rest on | Fixed |
| 7 | MAJOR | Home-only allowlist excludes e.g. apartment lots without demonstrating no legitimate opportunity | **Open: founder decision** |
| 8 | INFO | Web and PDF share one view model | None |

Corrections are not yet re-reviewed.

## Passes 2 and 3, first attempt - not performed

Model `gpt-6.2-sol`; commit `4d5241c`. Both calls failed closed: the model returned `ESCALATE` with a non-empty `requiredChanges` array, which the reviewer's invariants reject. No findings were returned or recorded. The output format now states the rule (founder-approved, `05204d4`).

## Round 2 - all three passes at commit `5767768`, model `gpt-6.2-sol`

| Pass | Decision | Result |
|---|---|---|
| 1 report correctness | `f23d8674-604a-487f-b81b-daedd72c6133` | REVISE, 14 findings (11 major) |
| 2 commerce and isolation | `8062f85d-3f86-41a0-b210-841d4de3f8be` | REVISE, 12 findings |
| 3 live-screening fixes | `42f7db75-e5de-44be-bdd8-f276cfd96119` | ESCALATE (reserved): the frequent-transit source; plus 13 delegated findings |

Each finding was checked against the code. Resolutions:

**Pass 1** (PP-01 to PP-07): density base count stated beside the small-lot allowances and not as a maximum; floor area a stated one-house-plus-ADU scenario reconciled with the small-lot figure, stacked figure beside the base; coverage not asserted when the counted lot area is unknown, row-owned percentage, mapped outlines exceeding the lot flagged not clamped, roof outlines not called coverage or usable space; malformed density allowances and band tables unknown; permit exemptions need their condition rows; deck, garage and ADU-size sentences follow their rows (conditional cap, exclusions, existing-space relief, conversion row, rear-setback-only 3 ft); a mapped hazard is a reason to check, not an effect on every project; overlays and limited coverage give specific investigation items; zoning gaps in the overview; empty hazard list is not "checked"; the PDF states the next step. Fixed, with a regression test each. **Not changed:** an expected-row list for every non-core standard (core standards are enforced by eligibility; the limitation is stated), amenity area and tree protection (interpretation; open).

**Pass 2:** R1 flag and R2 eligibility re-checked at generation (fail and refund), deterministic county records, trimmed labels, minimum-useful-report check; R7 parcel boundary and unusable zone designations also fail fence, deck and ADU; R6 analytics bounded to a time budget in customer flows and inside the payment transaction (savepoint with lock and statement timeouts restored), verified against a really locked table. **Verified and not changed (payment, founder decision pending):** amount and currency are not validated at payment confirmation; a succeeded refund on the same payment marks the order refunded without matching it to the intended refund or amount; the purchase-snapshot update is not first-write-wins; interrupted session creation depends on a customer retry; reconciliation stops at the first failing check. **Verified and left:** report_ready and checkout_started count attempts as well as transitions (documented); parcel_found can fire without a boundary.

**Pass 3:** unanswered transit lookup is now said even when the setback holds either way; floor-area wording no longer says a shed or garage always counts and covers a lot partly Neighborhood Residential; blank or unusable zone designations fail the three screenings; neighbor zoning that does not cover the buffer is unknown; the commercial ADU keeps the landmark failure; a layer-less "answered" ECA fact no longer records a healthy source; building-outline failure is said for sheds; a conversion with no matched building prints no 0 sq ft estimate; the ADU headline withholds a read when a hazard map did not answer; one environmental section on web and PDF; the matrix test now asserts every case injected a failure and asserts the transit and coverage cases. **Escalated:** frequent transit source (founder decision). **Not changed, pre-existing and governed:** hardcoded 50% and 60% coverage figures in the shed and garage evaluators, the ADU alley zero-rear-setback result (a governed rule test case; decision requested), rear-yard coverage, and a targeted sight-triangle finding for a fence by an alley.

## Status of every earlier finding (as of 2026-12-11)

Status words are fixed by `CLAUDE.md`. **No finding below is "corrected and independently approved": no review of this work has returned APPROVE.** Passing tests are not approval. Commits: round-1 fixes `347541a..` (before `5767768`); round-2 fixes `3ace2ab`, `abe937b`, `6b221fa`, `5b0cfe7`, `140b8ca` on branch `fix/review-round-2`; payment hardening `65fd70a` on branch `fix/payment-hardening`. Round 3 (re-review of all of these) — see the section at the end of this file once it has run.

Key: **B** corrected, awaiting independent approval · **C** still open · **D** disputed with evidence · **E** awaiting a reserved founder decision.

### Round 1 — `db55d995-0540-4a78-9807-b151ca4f1849` (ESCALATE, commit `f36f19d`)

| # | Status | Note |
|---|---|---|
| 1 critical-area maps unretrieved gave favorable figures | B | Re-reviewed in round 2, which raised related coverage findings (PP-03), also B |
| 2 deck coverage percentage unsupported | B | |
| 3 "possible, with constraints" label and 15/50/75% margins | B (decided) | Founder decision 2026-12-10: label "Constraints found"; margins stay as caution triggers (`founder-decisions.md`) |
| 4 unsupported zoning read as "no major obstacle" | B | |
| 5 unreadable rule vanished, status stayed affirmative | B | Round 2 PP-05 extended this; also B |
| 6 `ruleVersionsUsed` omitted rows | B | |
| 7 home-only allowlist | B (decided) | Founder decision 2026-12-10: homes only for now; fence/deck/ADU fail-and-refund when zoning is unreadable |
| 8 INFO, shared view model | n/a | |

### Round 2, pass 1 — `f23d8674-604a-487f-b81b-daedd72c6133` (REVISE, commit `5767768`)

| # | Sev | Status | Note |
|---|---|---|---|
| 1 | MAJOR | B | density: base count stated beside small-lot allowances, not a maximum |
| 2 | MAJOR | B | floor area: stated one-house-plus-ADU scenario, reconciled |
| 3 | MAJOR | B | coverage: unknown counted area is unresolved; row-owned percentage; outlines over the lot flagged |
| 4 | MAJOR | B | margins described as caution triggers |
| 5 | MAJOR | B | malformed or missing standards are unreadable, said, and lower the status |
| 6 | MAJOR | B | zoning gaps carried into facts and headlines |
| 7 | MAJOR | B | deck conclusion follows its checks |
| 8 | MAJOR | B | ADU exceptions (existing-space relief, conditional cap, conversion) |
| 9 | MAJOR | B | garage rear-setback-only 3 ft |
| 10 | MAJOR | B | permit exemptions require their condition rows |
| 11 | MAJOR | B | overlays and limited coverage give specific next steps |
| 12 | MINOR | B | PDF states the next step |
| 13 | MAJOR | B | checkout/fulfillment tests of home-only and failed-zoning rules (`eligibility-and-request`, `property-potential.integration`) |
| 14 | INFO | n/a | |
| (open, not a defect list item) | | C | amenity area (SMC 23.44.110) and tree protection (SMC 25.11) for an added shed/garage: interpretation, founder decision requested; limitation stated in the report |

### Round 2, pass 2 — `8062f85d-3f86-41a0-b210-841d4de3f8be` (REVISE, commit `5767768`)

| # | Sev | Status | Note |
|---|---|---|---|
| 1 flag does not stop issued sessions | MAJOR | B | generation fails and refunds when the flag is off |
| 2 eligibility not enforced at generation | MAJOR | B | home recheck, deterministic county records, minimum-useful-report check |
| 3 county lookup order-dependent | MAJOR | B | conflicting county records are a failure; padding never decides |
| 4 snapshot overwrite by concurrent checkout | MAJOR | B | `65fd70a`, `payment-hardening.record.md` §3 (**payment, shared infrastructure**) |
| 5 interrupted session creation / stale replay | MAJOR | B | `65fd70a` §4 |
| 6 amount and currency not validated | MAJOR | B | `65fd70a` §1 |
| 7 refund not matched / indefinite pending | MAJOR | B | `65fd70a` §2 |
| 8 backstop incomplete / stops at first failure | MAJOR | B | `65fd70a` §5 |
| 9 analytics on critical paths unbounded | MAJOR | B | time budget; in-transaction savepoint with lock/statement timeouts; real locked-table test |
| 10 funnel mixes retries with events | MAJOR | D | `checkout_started` and `report_ready` are named and documented as attempt counts, not unique conversions; only `checkout_completed` is once-per-transition. Disputed as a defect; awaiting the reviewer's view |
| 11 parcel boundary not in the guard | MAJOR | B | parcel boundary and unusable zone designations also fail fence, deck and ADU |
| 12 packet insufficient (evidence gaps) | MAJOR | B | evidence supplied in round 3 |

### Round 2, pass 3 — `42f7db75-e5de-44be-bdd8-f276cfd96119` (ESCALATE, commit `5767768`)

| # | Sev | Status | Note |
|---|---|---|---|
| 1 frequent-transit source equivalence | MAJOR | **E** | Investigation complete: `aidlc-docs/decisions/2026-12-11-frequent-transit-area-source-investigation.md`; recommendation Option A; **active logic unchanged; awaiting founder decision** |
| 2 failed transit lookup can vanish from ADU report | MAJOR | B | said even when the setback holds either way |
| 3 NR floor-area notice overstates / disappears on split lot | MAJOR | B | |
| 4 material standards omitted or too broad | MAJOR | C | amenity area, tree protection, hardcoded 50%/60% in shed/garage evaluators, rear-yard coverage, fence sight triangle at an alley: pre-existing, governed, not introduced here; stated as unchecked where the report touches them. Needs founder decision on interpretation/activation |
| 5 incomplete zoning bypasses fail-and-refund | MAJOR | B | |
| 6 commercial ADU drops landmark failure | MAJOR | B | |
| 7 environmental evidence conflates partial/indeterminate/positive | MAJOR | B | |
| 8 ADU density gross-parcel vs verified | MAJOR | B | |
| 9 building-outline failure silent | MAJOR | B | |
| 10 web/PDF parity for shed/garage environmental | MAJOR | B | one shared section |
| 11 coverage figures not tied to ACTIVE rows | MAJOR | D | the ADU/whole-property paths read the row; the shed/garage evaluator's 50/60% constants predate this work and are governed rule behavior; changing them is a regulatory-logic change |
| 12 ADU positive headline with unchecked inputs | MAJOR | B | headline withheld when a hazard map did not answer |
| 13 failure matrix did not prove acceptance criteria | MAJOR | B | matrix now asserts every case injected a failure, the transit and coverage cases, and the refund outcome; baseline retried when a live source flakes (`140b8ca`) |
| 14 INFO | | n/a | |

Also awaiting a founder decision and not a reviewer finding: whether an ADU at an alley should keep its governed no-rear-setback result (kept, with a stated Chapter 23.53 disclosure).

## Round 3 — reviewer decisions at `c0c9827`, model `gpt-6.2-sol` (2026-12-11)

| Gate | Decision | Result |
|---|---|---|
| `payment-infrastructure-hardening` (new) | `69154135-28cb-4b10-a8bd-db43be3091f4` | REVISE, 10 findings (all MAJOR) |
| `property-potential-report-correctness` | `7b7eff20-c445-493e-b1cc-07c7d72bbfba` | REVISE, 14 findings (12 MAJOR) |
| `property-potential-commerce-and-isolation` | `03817bb8-f029-4ba0-b2c3-36dfaaa72749` | REVISE, 14 findings |
| `live-screening-defect-fixes` | `7e22ad5e-36e7-4cd0-a919-dc44acbceb8a` | ESCALATE (reserved: transit source and ADU alley classification), 16 findings |

**No gate was approved.** The reviewer keeps finding new issues in each round; most are real refinements, some are pre-existing behavior or new product/policy asks. Every finding was checked against the code. Corrections are in `121958d` (payment) and `7bb8db9` (report content); both are tested (2,007 unit tests, live integration) and **awaiting independent approval**. Status (B corrected, awaiting approval · C still open · D disputed with evidence · E awaiting a reserved founder decision):

### Payment gate `69154135` (details in `construction/payment-hardening/record.md`, "Round 3")
| # | Status | Note |
|---|---|---|
| 1 snapshot not bound to the version the customer saw | B / C | Exact-content lock (no timestamp) is B. Binding checkout to a revision the customer reviewed (old browser tab buys newer content) changes the checkout API and flow: C, outside the five authorized weaknesses |
| 2 stale create replay; stored-session binding | B | The create response is a candidate only; the session is retrieved and bound (reference, price, currency, unpaid) before any URL or cookie |
| 3 captured payment that fails validation has no durable resolution; paid with no request | E / B | Policy for money taken on a mismatched session (hold vs auto-refund) is the founder's; the paid-with-no-request case now rolls back loudly (B) |
| 4 checkout vs settlement race; duplicate-flag overwrite | B / C | The duplicate-payment flag is conditional (B). A new PENDING order created as a first capture commits is pre-existing and caught by the duplicate-payment refund path (C, recorded) |
| 5 refund rollout strands lost legacy attempts | B | Idempotency-parameter refusal adopts exactly one unambiguous earlier refund, else fails for support |
| 6 refund id overwritten at the write | B | Recorded id → retrieve not create; conditional recorded write |
| 7 cron isolation incomplete; refund queue starvation | B | Per-item guards in reclaim; item failures propagate to the route; unavailable refunds rotate; the real runner is tested with failing dependencies |
| 8 saved-report recovery fencing | B / C | A job whose report was saved is never failed/refunded; earliest report per job deterministically (B). Ownership fencing against a live workflow is not added (C) |
| 9 delivery races; wrong order | B / C | Delivery joins on the authorizing order (B). A shared delivery claim across workflow and both cron checks is a redesign (C) |
| 10 evidence at the requested commit | B | Commit-pinned results in `audit.md`; webhook header corrected |

### Whole-property gates `7b7eff20` (report) and `03817bb8` (commerce)
Corrected (B): flood-only/short hazard lists are not "none mapped" and a historic flag does not turn an all-verification headline into reassurance; Lowrise/Midrise garage separation no longer narrowed to the rear; unreadable ADU coverage percentage compares nothing; floor-area figure says it uses the whole lot when the counted area is unknown and ignores outlines larger than the lot; the 300 sq ft "left" wording is a map-based comparison against a base reference; "settle" wording; deck ECA permit wording; "covers the property as a whole" wording; unlisted standards stated as not part of the report; county records differing only in spacing agree; empty environmental evidence is stated.
Still open or disputed: report 2 (coverage prose per qualifying-floor row) **C**; 5 (absent FAR row/band, missing side average treated as unreadable) **C**; 6 (deck badge from another project's coverage) **C**; 8 (rules tables omit some conditions, e.g. tall-structure side setbacks, wall-specific fence conditions) **C**; 9 (Lowrise conversion height note; Highrise inline vs stored citation conflict — governance, not changed by inference) **C**; 10 (follow-ups conditional on product availability) **C**; commerce 1 (flag stops new sessions; an already-open session paid later is refunded at generation per the founder's fail-and-refund decision — disputed as a defect) **D**; 3 (purchase gate on core rule-type presence) **C**; 4 (eligibility bound to the winning snapshot) **C**; 6 (mismatched capture policy) **E**; 7 (simultaneous identical event ledger conflict, MINOR) **C**; 11 (funnel counts attempts by design, documented) **D**; 12–13 (evidence of full paid journey at the commit) **C** — the paid fail-and-refund path is now tested end to end for fence, deck and ADU.

### Live-screening gate `7e22ad5e`
Reserved, awaiting the founder (**E**): 1 and 2 (frequent-transit source: whole-area membership, partial dataset) and 7 (ADU alley rear-setback classification). The reviewer's own recommendation for the founder: **leave the transit-dependent reduction unchecked in this release** (Option C of `decisions/2026-12-11-frequent-transit-area-source-investigation.md`; the investigation recommends Option A with strict inside-only; the founder chooses) and keep the alley result a labeled base-rule pass with Chapter 23.53 unchecked (the current behavior).
Corrected (B): ADU headline withheld when building outlines were not retrieved; an enlarged conversion gets no size PASS; incomplete zoning (under half the lot in a recognized zone) fails and refunds; the ECA lookup's response body is bounded by its timeout and truncated empty answers are unanswered; empty environmental evidence and older artifacts keep critical-area findings visible; floor-area instruction names total chargeable area including the proposal; the matrix and a new paid end-to-end test assert the refund outcome.
Open (**C**): 3 (a small genuine NR strip below the zoning share cutoff; neighbor zoning gaps), 5 (partial answers lose failure detail beyond the truncation case), 6 (ADU density from gross area when advisory layers return no hits), 8 (standards that disappear when a rule row is missing), 9 (hardcoded 50%/60% coverage constants in shed/garage evaluators: pre-existing governed behavior) — **D** for 9 as not introduced by this work, 15 (commit-level evidence of every earlier closure).

## Round 4 — reviewer decisions at `100a5c4` (branch `feature/round4-founder-decisions`), model `gpt-6.2-sol` (2026-12-11)

The reviewer was given the consolidated findings matrix, the founder decisions, the established acceptance criteria and the previous decisions, and was required to disposition every earlier finding and to relate each new finding to the criteria.

| Gate | Decision | Result |
|---|---|---|
| `payment-infrastructure-hardening` | `365ec566-413d-42c1-978b-75c66a96ce91` | REVISE — 14 findings (10 dispositions of `69154135`, 4 new in the exception/revision code) |
| `property-potential-report-correctness` | `e14f3d38-229e-4c1c-b368-f1fdf2e3b424` | REVISE — 39 (36 dispositions of 3 prior decisions, 3 new) |
| `property-potential-commerce-and-isolation` | `6cc5e259-de3e-4d86-acae-2cd30a904d74` | REVISE — 32 (26 dispositions, 6 new) |
| `live-screening-defect-fixes` | `7bdfb29e-8a45-4691-b05f-205b5e93ef18` | REVISE — 33 (30 dispositions, 3 new) |

**Nothing was approved. Nothing was escalated**: the transit decision and the alley interpretation are no longer reserved items — the reviewer accepted both as implemented ("correctly scopes the ADU alley pass to the zoning setback"; "implements the founder's transit decision in the setback calculation").

**Dispositions of earlier findings (all gates, 102 entries):** 32 resolved, 59 not resolved (most "resolved for the instance, not the class"; payment paths verified exhaustively across interleavings), 11 where the reviewer disagrees with the implementer's classification (e.g. the duplicate-capture race and delivery race are in scope, not pre-existing). The matrix's DISPUTED rows: the reviewer says the evidence does not persuade it that the flag must also revoke issued sessions ("the recorded fail-and-refund policy is not session revocation, so I do not…" — it stops short of requiring a policy change but asks to stop new charges and refund races) and that the 50/60% constants are a separate task but a report may not publish an unsupported figure or citation.

**New findings in code written this pass (all within criteria, "introduced by correction"), now corrected and tested (branch head after `100a5c4`):** N2 exception settlement did not check currency or refund identity and could resolve without closing the order — now identity/currency checked, resolved exceptions repaired idempotently, order closed only for the bound session; N3 the customer could be told a pending refund succeeded and a crash could suppress the notice — now sent only after success, mark after send; N4 the exception queue could starve and a stuck refund's age was reset by polling — now rotation and a new `orders.refund_requested_at` (migration 0012); N1 retiring/backfilling legacy orders could relabel an order for other terms or race a session bind — now backfill only for the order's own terms and the retire write is conditional; paid anomalies at reconciliation are queued; garage and shed say a missing floor-area row; one wording defect. Tests: `payment-exceptions.integration.test.ts` now 24.

**Not corrected in this pass, still open after round 4** (the reviewer's other "not resolved" dispositions): they concern interleavings and completeness in pre-existing payment paths (webhook/retrieval settlement conditional on current refund identity; a second checkout racing a first capture; delivery claim; runner stall guarantees), report-content completeness (coverage prose per qualifying row, deck badge basis, rules-table omissions, next-step availability, FAR-band completeness, the NC height conditional allowances), and live-screening completeness (partial lookups, density gross-area scenario, unqueried exclusions, conversion height row, citations tied to ACTIVE rows). Each is in the matrix. **Assessment:** four rounds have not converged on a state the reviewer approves; the findings are now overwhelmingly refinements of correct-in-the-common-case behavior plus interleaving edge cases, and the review standard applied to pre-existing payment code is "safe under every interleaving". The founder is asked to decide the acceptance standard (see `aidlc-state.md`, pending decisions).
