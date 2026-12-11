# Consolidated findings matrix — independent review rounds 2 and 3

*Generated 2026-12-11 from `.ai/reviewer/decisions.jsonl` (the only record of reviewer decisions) and classified by the implementer; the machine-readable form is `findings-matrix.json`. Classification is the implementer's reading and is itself open to the reviewer's challenge (round 4 is asked to confirm or contest it). Round 1 (`db55d995`, 7 findings, all corrected) is in `independent-review-record.md`. **No finding in this matrix is independently approved.***

Stable identifiers: `F-<gate-round>-<n>` where the prefix is `R2P1/R2P2/R2P3` (round 2, gates report/commerce/live fixes), `R3PAY` (round 3, payment) and `R3P1/R3P2/R3P3` (round 3, report/commerce/live fixes), and `<n>` is the finding's position in the decision. Origin classes: **RECURRING** (the same class of defect as an earlier finding, still present in a later round), **INTRODUCED_BY_CORRECTION** (a defect a correction created), **NEW_IN_SCOPE** (not previously raised, inside the established acceptance criteria), **PRE_EXISTING_OUT_OF_SCOPE** (present before this work and not required by its acceptance criteria), **NEW_CRITERION** (a new product or acceptance requirement), **ARCHITECTURAL** (an improvement or decision rather than a correctness defect), **DISPUTED** (the implementer disputes it with evidence; not resolved unilaterally), **EVIDENCE_GAP** (the packet lacked evidence; not a defect), **INFORMATIONAL**.
Status: corrected awaiting independent approval · still open · disputed (awaiting the reviewer's view) · founder decision made and implemented (awaiting independent approval).

## Summary

| Origin class | Round 2 (40) | Round 3 (54) | Both (94) |
|---|---|---|---|
| RECURRING | 4 | 28 | 32 |
| NEW_IN_SCOPE | 20 | 6 | 26 |
| INTRODUCED_BY_CORRECTION | 0 | 4 | 4 |
| PRE_EXISTING_OUT_OF_SCOPE | 7 | 3 | 10 |
| NEW_CRITERION | 1 | 2 | 3 |
| ARCHITECTURAL | 1 | 1 | 2 |
| DISPUTED | 2 | 3 | 5 |
| EVIDENCE_GAP | 3 | 3 | 6 |
| INFORMATIONAL | 2 | 4 | 6 |

Status of all 94: corrected awaiting approval **62**, founder decision implemented awaiting approval **4**, still open **16**, disputed **6**, informational **6**. Independently approved: **0**.


## What the repetition means (analysis, 2026-12-11)

**Question from the founder:** do the repeated revisions reflect implementation quality, incomplete earlier reviews, expanding review scope, or inconsistent acceptance criteria?

**Findings from the data** (counts above):
1. **Round 3 is mostly the same classes coming back (28 of 54, 52%, RECURRING).** The strongest recurrence is in the whole-property report (coverage and floor-area prose, rule-completeness, deck/garage wording, rules tables, next steps) and in payment confirmation/refund/cron. In each, round 2's finding named an *instance* and the correction fixed that instance and its close neighbours rather than the *class* ("every standard the report states must be tied to its row, and a missing or malformed row must be said"). That is an **implementation-quality and method problem on my side**: I closed the cited example, not the invariant, so the reviewer found the next instance. It is not inconsistency by the reviewer.
2. **Few defects were introduced by corrections (4 of 54, 7%)**: the Lowrise/Midrise garage wording (a regression from narrowing the NR rule), and three payment-rollout issues (a timestamp-based lock, legacy refunds, the refund-id write). So the corrections are mostly safe, but not free of regressions; each now has a test.
3. **Round 2 was an incomplete view, and round 3 had more evidence.** Round 2's packet omitted the county adapter, eligibility tests, rule rows and rendering code (the reviewer said so in `8062f85d`/12 and `03817bb8`/13); round 3 supplied them and the reviewer read the payment paths in far more depth. 20 of round 2's findings were NEW_IN_SCOPE (first review of that code at depth); round 3 found only 6 new in-scope defects. **That pattern is convergent for new in-scope defects, and divergent only because recurrences are not yet fixed at class level.**
4. **Scope expanded in a small, identifiable way.** 3 findings are new criteria/product requirements and 10 are pre-existing, out of scope (hardcoded 50/60% coverage constants in shed/garage evaluators; amenity-area and tree-protection standards not screened; the delivery-claim design; a Highrise citation conflict in governed rows; and similar). They are legitimate observations but are not defects introduced by this work and not in its acceptance criteria. The reviewer correctly asked that gaps be *disclosed*, which the reports now do (a standing limitation).
5. **Acceptance criteria were partly inconsistent.** Two criteria in the gate packets conflict with existing governed behavior: "no regulatory figure is stated that is not carried by an ACTIVE rule" (the shed/garage 50/60% constants are pre-existing governed evaluator behavior), and "the production flag is a complete sales stop" (the founder-approved policy is fail-and-refund at generation, not revoking issued sessions). These two account for most DISPUTED items. They need an explicit founder/reviewer ruling rather than another code change.
6. **Founder-settled items re-raised?** Rarely: the reviewer itself repeats (as INFO) that home-only sales, the label and the fail-and-refund policy are not reopened. Transit (reserved) and alley classification were genuinely open and are now decided/reconciled.

**Conclusion.** Mainly (a) implementation method — class vs instance — and (b) incomplete evidence in round 2; a minor part is (c) scope growth and (d) two inconsistent criteria. It is not evidence of an unstable reviewer. **Convergence measures adopted for round 4:** the reviewer receives this matrix, the founder decisions, the established acceptance criteria per gate (below) and is required to give an explicit disposition for every earlier finding; each new finding must say whether it is within the established criteria; recurring classes were fixed at the class level in this pass wherever practical (listed in the review record).

## Pre-existing and out-of-scope findings: do they compromise the release?
They do not make the current release unsafe: each is either governed behavior (the 50/60% constants; every figure still comes from a reviewed rule's authority and is stated with its limits), a stated limitation (amenity area, tree protection, design standards, wall-specific fence conditions, accessory height in a required setback — now in every report's limitations), or an engineering improvement (shared delivery claim, ownership fencing). Recommended handling: a separately prioritized backlog (`aidlc-state.md`, "Separately prioritized work"), not round-4 blockers. **One genuine scope decision for the founder** (not blocking): whether the unscreened standards (amenity area SMC 23.44.110, tree protection SMC 25.11) should ever be researched and activated — a product/regulatory expansion, currently disclosed as unscreened.

## Established acceptance criteria per gate (as given to the reviewer since round 1; unchanged)
- **Report correctness:** no status or sentence claims more than the established facts support; every limit and citation agrees with the ACTIVE row it comes from; a failed or missing lookup never produces an affirmative or negative conclusion; nothing is concluded that depends on where a structure would stand; web and PDF carry the same conclusions, caveats and citations; the report never invents certainty.
- **Commerce and isolation:** with `PROPERTY_POTENTIAL_ENABLED` unset in production the report cannot be bought; a customer is never charged for a report that cannot be produced, or is refunded; payment confirmation and fulfillment are idempotent and recover from partial failure; analytics store no personal data and cannot break a customer flow; eligibility does not exclude legitimate residential opportunities.
- **Live-screening corrections:** a lookup that did not answer is stated as unchecked and never reads as clean; no regulatory figure is stated that is not carried by an ACTIVE rule (see dispute above); no rule is activated and no paid data source introduced; web and PDF state the same constraints; existing behavior is not otherwise changed.
- **Payment integrity (added 2026-12-11):** a payment confirms an order only for its own amount, currency and session; a refund settles an order only if it is that order's own; a mismatched or unassociated capture is recorded durably, refunded only when unambiguous, otherwise queued for a person; the purchase is bound to the reviewed revision; the backstop isolates failures and recovers partial states.

## Matrix

| ID | Decision | Sev | Scope | Origin | Recurs | Status | Finding (first sentence) |
|---|---|---|---|---|---|---|---|
| F-R2P1-01 | `f23d8674` 2 | MAJ | whole-property report | NEW_IN_SCOPE |  | B | The ADU report presents a base density calculation as the parcel’s maximum |
| F-R2P1-02 | `f23d8674` 2 | MAJ | whole-property report | NEW_IN_SCOPE |  | B | The NR floor-area calculation silently assumes one existing dwelling, although the report is sold for duplexes through fourplexes |
| F-R2P1-03 | `f23d8674` 2 | MAJ | whole-property report | RECURRING | F-R1-1 | B | Coverage both overstates what is known when maps fail and misstates how exceptions work |
| F-R2P1-04 | `f23d8674` 2 | MAJ | whole-property report | RECURRING | F-R1-3 | B | The three approved margins are caution triggers, but the report does not consistently describe them as such |
| F-R2P1-05 | `f23d8674` 2 | MAJ | whole-property report | RECURRING | F-R1-5 | B | Rule completeness still fails open |
| F-R2P1-06 | `f23d8674` 2 | MAJ | whole-property report | NEW_IN_SCOPE |  | B | Incomplete zoning and mapping are not carried consistently into facts and headlines |
| F-R2P1-07 | `f23d8674` 2 | MAJ | whole-property report | RECURRING | F-R1-2 | B | Deck conclusions still exceed the checks |
| F-R2P1-08 | `f23d8674` 2 | MAJ | whole-property report | NEW_IN_SCOPE |  | B | The ADU rules table omits exceptions that materially change what a homeowner can investigate |
| F-R2P1-09 | `f23d8674` 2 | MAJ | whole-property report | NEW_IN_SCOPE |  | B | The garage reader broadens an NR placement exception |
| F-R2P1-10 | `f23d8674` 2 | MAJ | whole-property report | NEW_IN_SCOPE |  | B | Permit provenance is fixed for complete NR deck and fence inputs, but missing condition rows silently broaden the advice |
| F-R2P1-11 | `f23d8674` 2 | MAJ | whole-property report | NEW_CRITERION |  | B | The report does not consistently convert property findings into useful next steps |
| F-R2P1-12 | `f23d8674` 2 | MIN | whole-property report | NEW_IN_SCOPE |  | B | Web and PDF share statuses, summaries, fact citations, rules and placement caveats in the supplied rendering code, but not the project-specific follow-up |
| F-R2P1-13 | `f23d8674` 2 | MAJ | whole-property report | EVIDENCE_GAP |  | B | The packet does not establish that the approved home-only and failed-zoning rules work at checkout and fulfillment |
| F-R2P1-14 | `f23d8674` 2 | INF | whole-property report | INFORMATIONAL |  | - | Pass-1 continuity: the old feasibility label is removed from the shared customer view, direct deck coverage percentages are removed, the fully unsupported headl |
| F-R2P2-01 | `8062f85d` 2 | MAJ | commerce, payment, isolation | DISPUTED |  | D | The production flag blocks new sessions but is not a complete sales stop |
| F-R2P2-02 | `8062f85d` 2 | MAJ | commerce, payment, isolation | NEW_IN_SCOPE |  | B | Generation does not enforce the eligibility promise made at checkout |
| F-R2P2-03 | `8062f85d` 2 | MAJ | commerce, payment, isolation | NEW_IN_SCOPE |  | B | The county lookup can make eligibility depend on which record appears first |
| F-R2P2-04 | `8062f85d` 2 | MAJ | commerce, payment, isolation | PRE_EXISTING_OUT_OF_SCOPE |  | B | Concurrent checkout can overwrite the purportedly immutable purchase snapshot, allowing fulfillment to use a configuration other than the one locked for purchas |
| F-R2P2-05 | `8062f85d` 2 | MAJ | commerce, payment, isolation | PRE_EXISTING_OUT_OF_SCOPE |  | B | Interrupted Stripe session creation depends on a customer retry, and its replay path does not check whether the returned session is still payable. |
| F-R2P2-06 | `8062f85d` 2 | MAJ | commerce, payment, isolation | PRE_EXISTING_OUT_OF_SCOPE |  | B | A signed paid event is checked against the stored order and session, but the code shown does not verify that Stripe confirmed the expected amount and currency. |
| F-R2P2-07 | `8062f85d` 2 | MAJ | commerce, payment, isolation | PRE_EXISTING_OUT_OF_SCOPE |  | B | Refund processing can leave a customer in an indefinite pending state or show a full refund after only a partial refund. |
| F-R2P2-08 | `8062f85d` 2 | MAJ | commerce, payment, isolation | PRE_EXISTING_OUT_OF_SCOPE |  | B | The fulfillment backstop does not recover every durable partial state, and an unrelated workflow-start failure can prevent later refund work from being attempte |
| F-R2P2-09 | `8062f85d` 2 | MAJ | commerce, payment, isolation | NEW_IN_SCOPE |  | B | Analytics is best-effort for ordinary insert errors, but it still runs on customer-critical paths |
| F-R2P2-10 | `8062f85d` 2 | MAJ | commerce, payment, isolation | DISPUTED |  | D | The funnel mixes retry counts with business events |
| F-R2P2-11 | `8062f85d` 2 | MAJ | commerce, payment, isolation | NEW_IN_SCOPE |  | B | The shared fence, deck and ADU guard checks the zoning context, not the parcel-boundary fact |
| F-R2P2-12 | `8062f85d` 2 | MAJ | commerce, payment, isolation | EVIDENCE_GAP |  | B | The packet is insufficient to close the prior regulatory findings or verify the paid journey |
| F-R2P3-01 | `42f7db75` 2 | MAJ | live screenings | ARCHITECTURAL |  | E | The frequent-transit substitution is not established as equivalent to the adopted regulatory source |
| F-R2P3-02 | `42f7db75` 2 | MAJ | live screenings | NEW_IN_SCOPE |  | B | A failed transit lookup can still disappear from a delivered ADU report |
| F-R2P3-03 | `42f7db75` 2 | MAJ | live screenings | NEW_IN_SCOPE |  | B | The NR floor-area notice overstates what is known and can disappear on a split lot |
| F-R2P3-04 | `42f7db75` 2 | MAJ | live screenings | PRE_EXISTING_OUT_OF_SCOPE |  | C | Material standards are still omitted or presented too broadly |
| F-R2P3-05 | `42f7db75` 2 | MAJ | live screenings | NEW_IN_SCOPE |  | B | Incomplete zoning can bypass the fail-and-refund gate or be read as proof that no residential neighbor exists |
| F-R2P3-06 | `42f7db75` 2 | MAJ | live screenings | NEW_IN_SCOPE |  | B | The commercial ADU path drops the new landmark-lookup failure flag. |
| F-R2P3-07 | `42f7db75` 2 | MAJ | live screenings | NEW_IN_SCOPE |  | B | Environmental evidence still conflates a partial lookup, an indeterminate result, and positive map evidence |
| F-R2P3-08 | `42f7db75` 2 | MAJ | live screenings | NEW_IN_SCOPE |  | C | The ADU density correction does not consistently distinguish a gross-parcel scenario from a verified allowance |
| F-R2P3-09 | `42f7db75` 2 | MAJ | live screenings | NEW_IN_SCOPE |  | B | Failed building-outline lookups can silently remove a coverage assessment or produce a fabricated measurement. |
| F-R2P3-10 | `42f7db75` 2 | MAJ | live screenings | NEW_IN_SCOPE |  | B | Web/PDF parity remains incomplete for shed and garage environmental constraints |
| F-R2P3-11 | `42f7db75` 2 | MAJ | live screenings | PRE_EXISTING_OUT_OF_SCOPE |  | D | Coverage figures and decisions are not consistently tied to the ACTIVE rows carrying them |
| F-R2P3-12 | `42f7db75` 2 | MAJ | live screenings | NEW_IN_SCOPE |  | B | Pass 1's whole-property uncertainty fix is partial, and the live ADU can still produce a positive feasibility headline with material site inputs unchecked |
| F-R2P3-13 | `42f7db75` 2 | MAJ | live screenings | EVIDENCE_GAP |  | B | The failure matrix does not establish the acceptance criteria or verify the approved refund outcome |
| F-R2P3-14 | `42f7db75` 2 | INF | live screenings | INFORMATIONAL |  | - | The founder's recorded decisions settle the status label, caution triggers, home-only sales, and fail-and-refund policy; those choices do not need to be reopene |
| F-R3PAY-01 | `69154135` 3 | MAJ | shared payment | NEW_CRITERION | F-R2P2-04 | B | The snapshot is first-write-wins on the supplied write paths, but checkout is not bound to the version the customer saw |
| F-R3PAY-02 | `69154135` 3 | MAJ | shared payment | RECURRING | F-R2P2-05 | B | Checkout resumption still trusts a potentially stale creation response |
| F-R3PAY-03 | `69154135` 3 | MAJ | shared payment | RECURRING | F-R2P2-06 | B | Confirmation rejects a wrong session, amount, or currency for a PENDING order, but an actual capture that fails validation has no durable resolution path |
| F-R3PAY-04 | `69154135` 3 | MAJ | shared payment | PRE_EXISTING_OUT_OF_SCOPE |  | B | Checkout can open a second payable order as the first capture commits |
| F-R3PAY-05 | `69154135` 3 | MAJ | shared payment | INTRODUCED_BY_CORRECTION | F-R2P2-07 | B | The refund rollout can strand legitimate refunds whose Stripe response was lost before deployment |
| F-R3PAY-06 | `69154135` 3 | MAJ | shared payment | INTRODUCED_BY_CORRECTION | F-R2P2-07 | B | Refund identity is validated against a read, but it is not protected at the write |
| F-R3PAY-07 | `69154135` 3 | MAJ | shared payment | RECURRING | F-R2P2-08 | B | Cron isolation is incomplete: one failed item still skips peers, some failures leave the route green, and a bounded batch can starve later refunds. |
| F-R3PAY-08 | `69154135` 3 | MAJ | shared payment | RECURRING | F-R2P2-08 | B | Saved-report recovery handles an old artifact on an unfinished job in isolation, but does not establish a single winner against the active workflow or its failu |
| F-R3PAY-09 | `69154135` 3 | MAJ | shared payment | PRE_EXISTING_OUT_OF_SCOPE |  | C | Delivery recovery can invalidate a link while it is being sent and can retry delivery using the wrong order's customer details. |
| F-R3PAY-10 | `69154135` 3 | MAJ | shared payment | EVIDENCE_GAP |  | B | The packet does not establish preservation of the shared paid journey at the requested commit. |
| F-R3P1-01 | `7b7eff20` 3 | MAJ | whole-property report | RECURRING | F-R2P1-06 | B | Incomplete zoning and hazard data still produce stronger conclusions than the evidence supports |
| F-R3P1-02 | `7b7eff20` 3 | MAJ | whole-property report | RECURRING | F-R2P1-03 | C | Coverage prose still misstates what was compared and which rows support it |
| F-R3P1-03 | `7b7eff20` 3 | MAJ | whole-property report | RECURRING | F-R2P1-04 | B | Retaining the three approved margins does not make the current explanations sound |
| F-R3P1-04 | `7b7eff20` 3 | MAJ | whole-property report | NEW_IN_SCOPE | F-R2P1-02 | B | The NR FAR scenario is labeled for two units, but its caution still classifies the parcel as if that were the relevant scenario, and the computation is not qual |
| F-R3P1-05 | `7b7eff20` 3 | MAJ | whole-property report | RECURRING | F-R2P1-05 | C | Rule completeness still fails open beyond the corrected core-height case |
| F-R3P1-06 | `7b7eff20` 3 | MAJ | whole-property report | RECURRING | F-R2P1-07 | C | The deck’s badge still depends on another project’s coverage comparison, and its permit prose strengthens an unresolved condition |
| F-R3P1-07 | `7b7eff20` 3 | MAJ | whole-property report | INTRODUCED_BY_CORRECTION | F-R2P1-09 | B | The attempted NR garage correction also changes the Lowrise and Midrise standard |
| F-R3P1-08 | `7b7eff20` 3 | MAJ | whole-property report | RECURRING | F-R2P1-08 | C | Several rules tables omit active conditions that materially change the guidance |
| F-R3P1-09 | `7b7eff20` 3 | MAJ | whole-property report | PRE_EXISTING_OUT_OF_SCOPE |  | C | The ADU conversion and commercial/Highrise references still need a source-fidelity pass |
| F-R3P1-10 | `7b7eff20` 3 | MAJ | whole-property report | RECURRING | F-R2P1-11 | C | Some next steps still promise more than screening can deliver |
| F-R3P1-11 | `7b7eff20` 3 | MAJ | whole-property report | RECURRING | F-R2P2-03 | B | An in-scope home can still be refused because of whitespace |
| F-R3P1-12 | `7b7eff20` 3 | MAJ | whole-property report | RECURRING | F-R2P1-13 | B | Round 3 supplies the county adapter and useful eligibility tests, but not commit-matched proof of the required checkout and paid-failure behavior |
| F-R3P1-13 | `7b7eff20` 3 | INF | whole-property report | INFORMATIONAL |  | - | The two renderers use the same statuses, summaries, facts, limit values, citations and placement caveats |
| F-R3P1-14 | `7b7eff20` 3 | INF | whole-property report | INFORMATIONAL |  | - | Prior-finding disposition: the approved status wording is present; the fully unsupported headline, empty ECA list, and single-zone gap display are corrected in  |
| F-R3P2-01 | `03817bb8` 3 | MAJ | commerce, payment, isolation | DISPUTED | F-R2P2-01 | D | The production flag blocks new checkout sessions, not payment on existing sessions |
| F-R3P2-02 | `03817bb8` 3 | MAJ | commerce, payment, isolation | RECURRING | F-R2P2-03 | B | County record selection is no longer order-dependent, but equivalent home records can still cause a false refusal |
| F-R3P2-03 | `03817bb8` 3 | MAJ | commerce, payment, isolation | NEW_CRITERION |  | C | The purchase gate treats core rule-type presence as enough to sell |
| F-R3P2-04 | `03817bb8` 3 | MAJ | commerce, payment, isolation | RECURRING | F-R2P2-04 | B | The first-write snapshot correction does not bind checkout eligibility to the snapshot that actually wins. |
| F-R3P2-05 | `03817bb8` 3 | MAJ | commerce, payment, isolation | RECURRING | F-R2P2-05 | B | Interrupted Stripe session creation still depends on a customer retry, and the retry can return a stale hosted checkout. |
| F-R3P2-06 | `03817bb8` 3 | MAJ | commerce, payment, isolation | RECURRING | F-R2P2-06 | B | Amount and currency validation now prevents incorrect fulfillment, but the supplied code does not show a durable resolution for money Stripe actually captured o |
| F-R3P2-07 | `03817bb8` 3 | MIN | commerce, payment, isolation | NEW_IN_SCOPE |  | C | Simultaneous delivery of the same event can fail at the ledger even though fulfillment does not run twice. |
| F-R3P2-08 | `03817bb8` 3 | MAJ | commerce, payment, isolation | INTRODUCED_BY_CORRECTION | F-R2P2-07 | B | The refund hardening handles a missed terminal webhook for a recorded, matching refund, but can strand legacy in-flight refunds and orders that already received |
| F-R3P2-09 | `03817bb8` 3 | MAJ | commerce, payment, isolation | RECURRING | F-R2P2-08 | B | Refund reconciliation can starve later orders, and some reconciliation failures do not reach the cron failure summary. |
| F-R3P2-10 | `03817bb8` 3 | MAJ | commerce, payment, isolation | RECURRING | F-R2P2-08 | B | A saved report can still be treated as a failed purchase, and the shared redelivery path does not reliably select the paying order. |
| F-R3P2-11 | `03817bb8` 3 | MAJ | commerce, payment, isolation | DISPUTED | F-R2P2-09 | D | The supplied analytics writers minimize stored data, but analytics can still delay shared customer work and misstate the funnel. |
| F-R3P2-12 | `03817bb8` 3 | MAJ | commerce, payment, isolation | NEW_IN_SCOPE | F-R2P2-11 | B | The whole-property flag does not isolate two separate changes to the public project screenings |
| F-R3P2-13 | `03817bb8` 3 | MAJ | commerce, payment, isolation | EVIDENCE_GAP | F-R2P2-12 | C | The packet provides more primary evidence than round 2, but does not verify the paid journey, migration rollout, or the earlier report-output corrections at thi |
| F-R3P2-14 | `03817bb8` 3 | INF | commerce, payment, isolation | INFORMATIONAL |  | - | The frequent-transit source decision remains reserved and unresolved |
| F-R3P3-01 | `7e22ad5e` 3 | MAJ | live screenings | ARCHITECTURAL | F-R2P3-01 | E | The adopted map is better supported than in round 2, but the implemented parcel-membership rule is not sound as an authoritative determination |
| F-R3P3-02 | `7e22ad5e` 3 | MAJ | live screenings | RECURRING | F-R2P3-01 | E | A partly missing or changed transit dataset can be treated as a verified negative |
| F-R3P3-03 | `7e22ad5e` 3 | MAJ | live screenings | RECURRING | F-R2P3-03 | C | The NR floor-area notice now recognizes subsection C exclusions and covers the ordinary split-lot case |
| F-R3P3-04 | `7e22ad5e` 3 | MAJ | live screenings | RECURRING | F-R2P3-05 | B | The approved fail-and-refund guard now catches all-blank designations and a failed parcel-boundary fact, but a materially incomplete zoning response can still b |
| F-R3P3-05 | `7e22ad5e` 3 | MAJ | live screenings | RECURRING | F-R2P3-07 | B | The environmental model now distinguishes a wholly unanswered individual hazard from a hit, and the all-layer outage no longer records a healthy source |
| F-R3P3-06 | `7e22ad5e` 3 | MAJ | live screenings | RECURRING | F-R2P3-08 | C | ADU density still treats gross parcel area as a verified allowance when queried advisory layers return no hits, even though the code cannot establish the counte |
| F-R3P3-07 | `7e22ad5e` 3 | MAJ | live screenings | DISPUTED | F-R2P3-01 | F | Several rear-setback statements overstate what was screened |
| F-R3P3-08 | `7e22ad5e` 3 | MAJ | live screenings | RECURRING | F-R2P3-04 | C | Applicable or potentially applicable standards still disappear from delivered reports |
| F-R3P3-09 | `7e22ad5e` 3 | MAJ | live screenings | RECURRING | F-R2P3-11 | D | The ACTIVE-rule figure criterion remains unmet |
| F-R3P3-10 | `7e22ad5e` 3 | MAJ | live screenings | RECURRING | F-R2P3-12 | B | The ADU headline still implies feasibility with material site checks missing |
| F-R3P3-11 | `7e22ad5e` 3 | MAJ | live screenings | NEW_IN_SCOPE |  | B | The fabricated conversion area on a failed outlines lookup was fixed, but a planned expansion can still receive a size pass calculated from the unchanged existi |
| F-R3P3-12 | `7e22ad5e` 3 | MAJ | live screenings | RECURRING | F-R2P3-13 | B | The revised failure matrix improves over round 2 but cannot prove the approved paid failure behavior or the transit and rendering assertions it claims to cover. |
| F-R3P3-13 | `7e22ad5e` 3 | MIN | live screenings | NEW_IN_SCOPE |  | B | The newer PDF source fixes the reported shed/garage parity defect for ordinary stored ECA facts |
| F-R3P3-14 | `7e22ad5e` 3 | MAJ | live screenings | NEW_IN_SCOPE |  | B | The new lookup paths increase external dependency work, and their advertised timeout does not bound response-body reads. |
| F-R3P3-15 | `7e22ad5e` 3 | MAJ | live screenings | EVIDENCE_GAP |  | C | The packet supports specific defect findings but not a complete commit-level verification of the five products or of every earlier closure |
| F-R3P3-16 | `7e22ad5e` 3 | INF | live screenings | INFORMATIONAL |  | - | Do not reopen home-only sales, the approved status labels or caution triggers, or the approved fail-and-refund policy |

Status codes: B corrected, awaiting independent approval · C still open · D disputed with evidence · E founder decision (transit) implemented, awaiting approval · F alley interpretation reconciled with primary sources, awaiting approval · - informational.

Evidence for each correction: see `independent-review-record.md` (round tables), `../payment-hardening/record.md`, `../../decisions/` (transit, alley), `../../operations/dependency-failure-test-investigation.md`, and the commit log of `main` and branch `feature/round4-founder-decisions`.
