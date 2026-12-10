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
