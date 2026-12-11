# Founder decisions on the whole-property report

Recorded verbatim from the founder's messages. Newer entries supersede older ones only where they say so.

## 2026-12-08 (directive)

> "I agree with both NO-GO recommendations and approve the following product decisions:
> - Restricting whole-property report purchases to residential properties with sufficient supporting data, provided the eligibility criteria do not incorrectly exclude legitimate residential development opportunities.
> - Replacing "Strong candidate" with "No lot-level obstacle found."
> - Requiring a meaningful physical-fit assessment before commercially launching the whole-property report at $9.99."

> "Keep `PROPERTY_POTENTIAL_ENABLED` disabled in production until I explicitly authorize launch."

## 2026-12-10 (answers to four questions, each the recommended option)

1. **Status label.** Question: "The reviewer says the property report's status 'Possible, with constraints' reads as 'you can build this' although physical fit is not checked. What should that status say?" Answer: **"Constraints found (Recommended)"** - "Says only what was established. The 15%, 50% and 75% caution thresholds stay as triggers for it."
2. **Who can buy.** Question: "Home-only sales exclude about 4,700 apartment lots and 4,900 vacant residential lots in Seattle. The reviewer says some may have real development opportunities. Who should be able to buy the property report?" Answer: **"Homes only for now (Recommended)"** - "House, townhouse, duplex to 4-plex. Exclusions recorded as a limitation. The report is written about adding to a home."
3. **Refunds.** Question: "In the live fence, deck and ADU screenings, if zoning or the parcel boundary cannot be read after payment, the customer gets a nearly empty report and the $9.99 is kept. What should happen?" Answer: **"Fail and refund (Recommended)"** - "Same as the property report: no charge for a report that checked almost nothing."
4. **Reviewer.** Question: "...GPT-6.2 Sol answered 'escalate' with a list of required changes attached, which the reviewer's rules reject... How should I get the passes to run?" Answer: **"State the rule (Recommended)"** - "Add one line to the output format: the list must be empty on escalate. What the reviewer accepts is unchanged. Stays on 6.2."

Where each is implemented: label and headline in `src/property-potential/{types,view,assess}.ts`; sales scope in `design.md` ("Who can buy") and `present-use.ts`; refunds in `requireReadableZoning` in `src/report-generation-orchestrator/pipeline.ts`; reviewer line in `tools/aidlc-reviewer/src/schemas.ts`.

## 2026-12-11 (second directive; full text verbatim in `aidlc-docs/audit.md`)
1. **Frequent-transit area**: SDCI's layer is a *potential-eligibility indicator*; a transit-dependent setback reduction is never applied as a definitive determination this release; no lot is told it is ineligible. Implemented in `evaluate-adu.ts`; documented with the SDCI question and enablement evidence in `decisions/2026-12-11-frequent-transit-area-source-investigation.md`. The physical-fit engine must not shrink a setback envelope from the indicator. **Note for governance:** the ACTIVE rule row `4275a4ae-…` (ADU_A3_SETBACKS, NR) still carries a stored test case ("6 ft … small lot in a frequent transit service area: only the 3 ft minimum applies" → KNOWN/PASS) that the evaluator no longer follows. Its specification (figures) is unchanged; superseding the row with a corrected test case needs Tier-1 approval and activation by the founder-designated operator and is **pending (not done)**. The evaluator is deliberately more conservative than the stored case until then.
2. **ADU at an alley**: retain the governed no-rear-setback interpretation with the Chapter 23.53 disclosure if demonstrably supported. It is: SMC 23.44.090 Table A (rear) and footnote 3 state it directly; subsection C is the Code's own cross-reference to 23.53. Reconciliation and primary sources: `decisions/2026-12-11-adu-alley-rear-setback-reconciliation.md`. Disclosure now cites 23.44.090.C.
3. **Mismatched payments**: durable payment exception handling authorized (payment integrity only; no pricing or refund-policy change). Implemented: `src/order-payment/exceptions.ts`, table `payment_exceptions`, admin read route, `scripts/resolve-payment-exception.ts`, cron check 10. See `construction/payment-hardening/record.md`.
4. **Revision-bound checkout**: authorized and implemented (`src/screening-request/revision.ts`).
5. **Flaky live test**: investigated, not declared resolved: `operations/dependency-failure-test-investigation.md`.
6. **Review-process assessment and round 4**: `construction/property-potential/findings-matrix.md`.
7. **Git workflow**: return to feature branches; no rewriting or force-pushing `main`; the round-3 commits were made directly on `main` (a deviation, recorded in `aidlc-state.md`).
8. Gates preserved: whole-property report off in production, price unchanged, no spatial-analysis work.
