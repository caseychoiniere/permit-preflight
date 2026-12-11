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
