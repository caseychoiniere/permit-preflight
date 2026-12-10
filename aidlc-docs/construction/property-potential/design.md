# Property Development Potential (whole-property report)

*Built 2026-12-01 on founder direction: "What can I build on this property?" - compose the existing engine into a property-level report; do not build another narrow project type.*

## What it is

A report for a parcel that answers three questions without the customer choosing a project first:

1. **What looks promising?** 2. **What looks difficult?** 3. **What should I investigate before spending money?**

It is requested as a screening request with `projectType = "property-potential"` and no project details, so it inherits checkout, status polling, payment recovery, report routes, PDF, email and account claiming unchanged. Price is unchanged ($9.99): no pricing decision was made.

## Composition, not a second engine

`src/property-potential/assess.ts` is pure. It takes the zoning context, the lot area, the mapped existing buildings, the mapped critical areas, whether the landmark lookup answered, the county's recorded use, and the ACTIVE rules each project type already uses, and returns a `PropertyPotentialResult`. It reuses the screening engine's critical-area exclusion and lot-coverage arithmetic (including its 50% and 60% figures) and adds no regulatory threshold of its own. Everything a customer sees is one of:

- a **limit read from an ACTIVE rule row** (`limits.ts`). The citation is always the row's own, never typed in code. The sentence carries whatever in the row's specification changes the answer (an average beside a minimum, an alley or unit-count variation, the condition on a permit exemption). A row with an unexpected shape contributes nothing.
- **arithmetic on a parcel fact and a rule figure** (lot-coverage limit and room by the mapped estimate, dwelling units allowed by lot area, floor-area limit),
- the **existing zoning layer's answer** (purchase eligibility and rule resolution decide supported / not applicable / not yet covered).

`ruleVersionsUsed` lists exactly the rule rows the report rests on. `tests/fixtures/active-rules-snapshot.json` is a copy of the ACTIVE rows (specification and cited sections) that the tests check sentences and citations against.

## Property-level versus placement-level

Kept apart everywhere. Setbacks, separations and heights at a lot line depend on where a structure would stand: they are shown as **limits flagged "depends on placement"** and never judged. The first version does not compute a development envelope (explicitly optional in the direction).

## Statuses

`STRONG_CANDIDATE`, `POSSIBLE_WITH_CONSTRAINTS`, `REQUIRES_VERIFICATION`, `MAJOR_CONSTRAINT_IDENTIFIED`, `NOT_APPLICABLE`, `NOT_YET_SUPPORTED`. They summarize the facts attached to each opportunity; they never replace them. They are decided in this order:

1. **Major**: only a deterministic property-level fact (no dwelling-unit allowance covers a house plus one ADU; unreachable with today's real rule, kept for correctness). Mapped building outlines never produce it.
2. **Needs verification**:
   - mapped buildings appear to be over the lot-coverage limit (shed, garage);
   - or any fact the answer rests on was not established: lot area; existing buildings; no building mapped at all (everything but a fence is added to a lot with a main building); critical-area data not retrieved, or any hazard layer inconclusive; the landmark lookup unanswered; a critical area of a lot-area-excluded kind is indicated, so the counted lot area is unknown (density, coverage); standards answered differently by the lot's zones; part of the lot matching no zone; only a conditional small- or mid-lot allowance would permit a house and an ADU.
3. **Constraints found** (internal code `POSSIBLE_WITH_CONSTRAINTS`; renamed 2026-12-10 on founder decision, after the independent review said "possible" reads as feasibility before fit is assessed; the three margins below stay as caution triggers for it): a mapped critical area, an overlay or district (the summary says its rules are not checked), limited lot-coverage room, mapped buildings covering most of the lot, floor area the mapped footprints alone already half-use, an ADU or deck where the mapped buildings appear over the coverage limit (an ADU inside the house adds no coverage).
4. **Strong** (shown to customers as "No lot-level obstacle found"): everything relied on was established and nothing checked stands in the way. It never means "feasible" or that anything fits: the summary says whether it would fit was not checked, names the unknown existing floor area where there is a floor-area limit, and, for an ADU, that the number of existing units is not checked. Possible-with-constraints answers say the same about fit.

- Not applicable: source-verified only (the existing `NOT_APPLICABLE` declarations). Not yet supported: says nothing about whether it is possible, and is never read as "no".

## Judgement margins

Three, named in code. Each is a product judgement, not a code figure, and each can only make an answer more cautious:

- `LIMITED_HEADROOM_FRACTION` 0.15: lot-coverage room under 15% of the limit is called limited.
- `FAR_FOOTPRINT_CAUTION_FRACTION` 0.5: floor area is called possibly limited when mapped footprints alone use half of a fixed floor-area limit. Below it nothing is concluded either way (upper floors are not mapped).
- `LITTLE_OPEN_GROUND_FRACTION` 0.75: mapped buildings covering three quarters of the lot leave "may be little open ground".

## Who it is for: the county's recorded use

The report answers what could be added to a home, so it is sold only when King County records the lot's present use as a single-family home, townhouse, duplex, triplex, 4-plex, historic residence or mobile home (`present-use.ts`; about 85% of Seattle parcels). A condominium, a business or institution (including a house in commercial use), a vacant lot or a record with no use is refused with the reason and nothing charged; an unreadable record is refused for the moment and can be retried. If the record cannot be read during generation, the job fails and a paid order is refunded. The assessment also refuses to be affirmative for a non-home use, in case a record changes between payment and generation. The other project screenings are unchanged.

## Fulfillment

If the zoning cannot be read at all while a report is being generated (checkout already refuses to sell in that state, so this means it failed after payment), the job fails and the existing failed-job path refunds a paid order. No report that answers nothing is delivered.

## Corrections of 2026-12-02

The first version (commit 347541a) was reviewed against the real rule rows and live parcels, and these were wrong: hand-typed citations that pointed at the wrong sections; limit sentences shorter and more permissive than the rules; lot coverage ignored for sheds, garages and decks; "strong candidate" despite unretrieved or inconclusive data, no mapped building, or a nearly fully covered lot; a "major constraint" on ADUs from roof-outline coverage at 1.5 times the limit (that margin is removed: outlines can over-count by more than that for small structures, and an inside-the-house ADU adds no coverage); a "none mapped" overview when a hazard layer had not answered; a silent absence of landmark status when its lookup failed; and "Nothing was charged" wording inside a report.

## Corrections of 2026-12-08

A sweep of the real pipeline over real parcels (`scripts/property-parcel-sweep.ts`) found: condominiums, offices and a commercial house told they were "strong candidates" for an ADU (now the recorded-use gate above); two map polygons of one zone reported as a split lot "NR, 53%; NR, 47%" (now merged by designation); "1 times the lot"; and affirmative wording that implied room. On 100 random home parcels, 7 of the 44 rated strong for an ADU had no spot 12 ft wide for a detached unit even 5 ft from every line and building, which is why no answer now implies fit.

**Regulatory currency, 2026-12-08.** Municode's current version (Nov 30, 2026; Supplement 45 Update 1, codified through Ord. 127500) does not mark Title 23 as changed from the Sep 25 version the rules were read from, and the uncodified land-use ordinances (127529, 127537, floodplain interim rules) do not touch the standards used here. The lot-coverage (SMC 23.44.080), density (23.44.060.A.4) and floor-area (23.44.050) figures the report computes with were compared with the live text and match. That comparison found one omission: the Neighborhood Residential floor-area limit covers all structures (23.44.050.B, no garage or shed exemption), which garage and shed answers now say. This was the implementer's check, not an independent or legal review.

## Corrections from independent review (decision db55d995, 2026-12-08)

No density or coverage-room figure is favorable when the critical-area maps were not retrieved; a deck gets no coverage percentage (its row only says which decks count), and is needs-verification where another project's row shows the lot over coverage; the 60% allowance is stated only where a row establishes it (sheds); a standard whose row cannot be read makes the answer needs-verification and says so; the headline never reads "no obstacle" when nothing could be assessed; and `ruleVersionsUsed` includes every row a sentence rests on. This supersedes the deck wording in "Statuses" above.

## ADU prominence and drill-down

ADU is first and a full card; the other four are compact expandable rows. Each opportunity has a "Rules that apply here" table and a link into the **existing** project screening with the parcel preselected (`/configure?parcel=<pin>&type=<type>`), so detailed findings are not duplicated.

## Rendering

One view model (`view.ts`) feeds the web component (`app/components/PropertyPotentialView.tsx`) and the PDF (`src/report-pdf-rendering/property-potential-html.ts`). The artifact stores `findings: []`, no model explanation (the report is the deterministic assessment) and the result under evidence `property-potential`.

## Availability

Off in production until the founder sets `PROPERTY_POTENTIAL_ENABLED=1` (no code change); on everywhere else. It is sold only where at least one opportunity can be assessed for the zoning (`propertyPotentialEligibility`) and the county records a home (`withPresentUse`): otherwise nothing is charged.

## Designed for what comes next

Not built, and not blocked by anything here:

- **Saved properties / comparison / bulk evaluation:** the result is keyed by `parcelId`, versioned (`version: 1`), pure (`assessPropertyPotential(input)` has no I/O, so many parcels can be assessed in a loop or queue), and carries its own `ruleVersionsUsed`.
- **Shareable reports / history:** the artifact is immutable and already carries the full result; the view model is independent of the page it renders in.
- **Buyer / investor workflows:** `statusCounts` and per-opportunity statuses are the comparison columns.

## Analytics

`product_events` (migration 0009): event name plus three coarse dimensions (project type, normalized zoning family, supported/unsupported coverage). No address, parcel, email, order id, IP or user agent, enforced by an allowlist and a test that fixes the table's columns. Written server-side, best-effort, where the action already happens; `checkout_completed` is written in the payment-confirmation transaction (in a savepoint) so it exists exactly once per real confirmation. No third-party provider. `npx tsx scripts/analytics-summary.ts [days]` prints the funnel and the zones customers want that are not yet supported.

## Who can buy (founder decision, 2026-12-10)

Homes only for now: house, townhouse, duplex, triplex, 4-plex (and historic residence, mobile home). Known exclusions, of about 189,600 Seattle parcels: roughly 4,700 apartment, 3,000 condominium and 4,900 vacant single-family parcels, plus businesses and institutions. Apartment and vacant lots may have real opportunities this report is not written to answer (the independent review raised this); revisit when the report is extended.
