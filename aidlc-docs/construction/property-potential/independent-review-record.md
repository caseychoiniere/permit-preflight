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
