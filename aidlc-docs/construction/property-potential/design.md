# Property Development Potential (whole-property report)

*Built 2026-12-01 on founder direction: "What can I build on this property?" - compose the existing engine into a property-level report; do not build another narrow project type.*

## What it is

A report for a parcel that answers three questions without the customer choosing a project first:

1. **What looks promising?** 2. **What looks difficult?** 3. **What should I investigate before spending money?**

It is requested as a screening request with `projectType = "property-potential"` and no project details, so it inherits checkout, status polling, payment recovery, report routes, PDF, email and account claiming unchanged. Price is unchanged ($9.99): no pricing decision was made.

## Composition, not a second engine

`src/property-potential/assess.ts` is pure. It takes the zoning context, the lot area, the mapped existing buildings, the mapped critical areas and the ACTIVE rules each project type already uses, and returns a `PropertyPotentialResult`. It contains no regulatory threshold of its own except two named judgement margins (below). Everything a customer sees is one of:

- a **limit read from an ACTIVE rule row** (`limits.ts`, with its citation and rule id; a row with an unexpected spec contributes nothing),
- **arithmetic on a parcel fact and a rule figure** (lot-coverage limit and headroom lower bound, dwelling units allowed by lot area, floor-area limit),
- the **existing zoning layer's answer** (purchase eligibility and rule resolution decide supported / not applicable / not yet covered).

`ruleVersionsUsed` lists exactly the rule rows limits were read from.

## Property-level versus placement-level

Kept apart everywhere. Setbacks, separations and heights at a lot line depend on where a structure would stand: they are shown as **limits flagged "depends on placement"** and never judged. Unknowns stay unknown (no lot area, no building outlines, no critical-area data, zoning unavailable -> "needs verification" with the reason). The first version does not compute a development envelope (explicitly optional in the direction).

## Statuses

`STRONG_CANDIDATE`, `POSSIBLE_WITH_CONSTRAINTS`, `REQUIRES_VERIFICATION`, `MAJOR_CONSTRAINT_IDENTIFIED`, `NOT_APPLICABLE`, `NOT_YET_SUPPORTED`. They summarize the facts attached to each opportunity; they never replace them.

- Strong: the zone is covered and nothing at the property level stands in the way. It never means "feasible": the summary says exact feasibility depends on placement.
- Possible with constraints: a mapped critical area, an overlay/district, a split zone, limited lot-coverage room, or floor area that the mapped footprints alone already half-use.
- Major: only a deterministic property-level fact: no dwelling-unit allowance covers a house plus one ADU (unreachable with today's real rule, kept for correctness), or existing mapped coverage so far past the limit that roof-outline over-counting cannot explain it.
- Not applicable: source-verified only (the existing `NOT_APPLICABLE` declarations). Not yet supported: says nothing about whether it is possible, and is never read as "no".

Two judgement margins, named in code with their reasons: existing mapped coverage counts as a *definite* obstacle only at >= 1.5x the lot-coverage limit (roof-edge outlines over-count the code's wall-line area; anything between "at the limit" and that is "may already be at the limit", a verification item), and floor area is called possibly limited when mapped footprints alone use >= 50% of the limit (upper floors are not mapped).

## ADU prominence and drill-down

ADU is first and a full card; the other four are compact expandable rows. Each opportunity has a "Rules that apply here" table and a link into the **existing** project screening with the parcel preselected (`/configure?parcel=<pin>&type=<type>`), so detailed findings are not duplicated.

## Rendering

One view model (`view.ts`) feeds the web component (`app/components/PropertyPotentialView.tsx`) and the PDF (`src/report-pdf-rendering/property-potential-html.ts`). The artifact stores `findings: []`, no model explanation (the report is the deterministic assessment) and the result under evidence `property-potential`.

## Availability

Off in production until the founder sets `PROPERTY_POTENTIAL_ENABLED=1` (no code change); on everywhere else. It is sold only where at least one opportunity can be assessed for the zoning (`propertyPotentialEligibility`): otherwise nothing is charged.

## Designed for what comes next

Not built, and not blocked by anything here:

- **Saved properties / comparison / bulk evaluation:** the result is keyed by `parcelId`, versioned (`version: 1`), pure (`assessPropertyPotential(input)` has no I/O, so many parcels can be assessed in a loop or queue), and carries its own `ruleVersionsUsed`.
- **Shareable reports / history:** the artifact is immutable and already carries the full result; the view model is independent of the page it renders in.
- **Buyer / investor workflows:** `statusCounts` and per-opportunity statuses are the comparison columns.

## Analytics

`product_events` (migration 0009): event name plus three coarse dimensions (project type, normalized zoning family, supported/unsupported coverage). No address, parcel, email, order id, IP or user agent, enforced by an allowlist and a test that fixes the table's columns. Written server-side, best-effort, where the action already happens; `checkout_completed` is written in the payment-confirmation transaction (in a savepoint) so it exists exactly once per real confirmation. No third-party provider. `npx tsx scripts/analytics-summary.ts [days]` prints the funnel and the zones customers want that are not yet supported.
