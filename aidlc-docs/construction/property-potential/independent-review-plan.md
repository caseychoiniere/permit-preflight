# Independent review plan (not yet run)

*Written 2026-12-08. The review had not run when this was written: the reviewer's OpenAI account had no credits. Nothing here is a review result.*

Reviewer: `aidlc-reviewer` (`tools/aidlc-reviewer`), model `gpt-5.6-sol`, run through its `review_gate` handler so every decision is recorded in `.ai/reviewer/decisions.jsonl`. Run `npm run smoke` in `tools/aidlc-reviewer` first. An MCP server process started before commit `90d4cf1` holds old code; reconnect it, or call the handler from a script.

Commits under review: `347541a` and everything after it up to the head at review time (record the exact hash in each submission).

Each pass is told not to assume the implementer's conclusions, to inspect the code and tests rather than summaries, and that passing tests are not proof of regulatory correctness.

## Pass 1: whole-property report correctness and customer value

Files: `src/property-potential/` (all), `src/report-pdf-rendering/property-potential-html.ts`, `app/components/PropertyPotentialView.tsx`, `design.md` in this folder, `tests/property-potential/assess.test.ts`, `tests/fixtures/active-rules-snapshot.json`.

Challenge: whether any status or sentence overstates what is known; the three judgement margins (15%, 50%, 75%); applicability, exceptions, precedence, citations, arithmetic and units against the rule rows; unknown or failed data producing an affirmative or negative conclusion; conclusions that need placement; web/PDF parity; whether the report is worth $9.99.

## Pass 2: eligibility, payment, fulfillment, analytics, isolation

Files: `src/zoning/eligibility-service.ts`, `src/property-intelligence/king-county-present-use.ts`, `src/property-potential/present-use.ts`, `src/checkout-fulfillment/index.ts`, `src/order-payment/repository.ts`, `src/screening-request/authorization.ts`, `src/analytics/events.ts`, `app/api/parcels/[pin]/zoning-eligibility/route.ts`, `src/report-generation-orchestrator/pipeline.ts`.

Challenge: whether home-only eligibility wrongly excludes legitimate residential opportunities (founder condition); checkout, confirmation, idempotency, refund and recovery from partial failure; analytics privacy, deduplication, migration safety and isolation from customer flows; bypassing the production flag; the intermittent integration failure fixed in `dcdf2f6`.

## Pass 3: live-product fixes

Files: `src/spatial-analysis/eca.ts`, `src/regulatory-rules-engine/{eca-implication,evaluate,evaluate-adu,evaluate-fence}.ts`, `src/zoning/{findings,context}.ts`, `src/property-intelligence/{seattle-zoning,seattle-eca}.ts`, `src/report-generation-orchestrator/{eca-display,pipeline}.ts`, `src/report-pdf-rendering/render.ts`, `app/components/ReportView.tsx`, and the tests `unanswered-lookups`, `nr-floor-area-disclosure`, `frequent-transit`, `dependency-failure.integration`.

Challenge: the two Neighborhood Residential disclosures against SMC 23.44.050 and 23.44.160; whether other applicable standards are still silently omitted (amenity area for an added shed or garage, SMC 23.44.110, and tree protection, SMC 25.11, are known open questions); whether any failed lookup can still read as the absence of a restriction; whether the walkshed view is the right reading of the frequent transit service area and its partly-inside handling.

## After the passes

Fix critical, high and material medium findings; resubmit the same gate with the previous decision id; repeat until nothing launch-blocking is open. Geometry design and implementation start only after Pass 1 and Pass 2 approve.
