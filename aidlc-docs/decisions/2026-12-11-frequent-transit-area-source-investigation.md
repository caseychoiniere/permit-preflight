# 2026-12-11 — Frequent Transit Service Area: is SDCI's layer an appropriate source for ADU screening?

**Status**: INVESTIGATION COMPLETE; **FOUNDER DECIDED 2026-12-11** (second directive, item 1; see "Founder decision and its consequences" at the end). The decision is implemented on branch `feature/round4-founder-decisions` and awaits independent review. The reviewer's escalation (decision `42f7db75-e5de-44be-bdd8-f276cfd96119`, and `7e22ad5e` in round 3) concerned this question; whether the reviewer considers it settled is for round 4 to say — it is not declared resolved here.

Requested by the founder on 2026-12-11. Evidence was gathered 2026-12-11 from the City's own publications; the Director's Rule text and every figure below are quoted from, or computed from, the sources listed. Where something could not be established it says so.

## Short answer

The layer is not a third-party or advisory proxy. **It is the map that Director's Rule 1-2026 itself adopts and links to.** The code defines the area by reference to "a map adopted by Director's Rule", the Rule links an official map viewer, and that viewer's "Frequent Transit Service Area" layer is the same ArcGIS item and the same data service the code reads. What cannot be shown from outside SDCI is that its permit reviewers use that same layer day to day, and the layer's data predates the Rule's effective date by seven weeks. My recommendation is **Option A** below: keep the layer, keep the strict inside-only rule, add provenance and a freshness guard, and ask SDCI one confirming question.

## 1. The code

| Provision | What it says (current text, Municode version 2026-11-30, codified through Ord. 127500) |
|---|---|
| SMC 23.84A.038 "T" | Defines the frequent transit service area as an area within 1,320 feet walking distance of a bus stop served by a frequent transit route, or within 2,640 feet walking distance of a rail transit station, **as shown on a map adopted by Director's Rule**; and defines "transit service, frequent" by scheduled headways (quoted in SDCI's layer description; weekday 6 a.m.–7 p.m. 15-minute average with no hour under three trips each direction, and lower evening and weekend frequencies). |
| SMC 23.44.090, Table A | **Side setback**: "Lots under 5,000 square feet within frequent transit service areas: 3 feet; all other lots: 5 feet average, 3 feet minimum." **Rear**: "Lots under 5,000 square feet within frequent transit service areas: 5 feet" (otherwise 15 or 10 ft when not abutting an alley). |
| SMC 23.44.080.F | Maximum lot coverage 60% within a frequent transit service area for development of the described form. |
| SMC 23.44.050 (Table A), 23.44.060.A.3 | Floor area and density alternatives within a frequent transit service area, for the described form. |
| SMC 23.42.022.G.1.c | Lowrise ADUs may reach 1,500 sq ft if the lot is in a frequent transit service area and has not been purchased for more than $1,000 in the past 20 years. |
| SMC 23.54.015.B and Table B | Parking reductions for sites within the mapped area (the section under which the Director adopts the map). |

**Where Permit Preflight uses the area today:** only the Neighborhood Residential ADU **side setback** on lots under 5,000 sq ft (rule `ADU_A3_SETBACKS`, `smallLotSideFt`/`smallLotAreaSqFt`). Shed and garage coverage bonuses that depend on it are reported as unknown ("no transit-service-area data source is integrated"), and the Lowrise ADU size cap is stated as a condition "not established here". The decision therefore affects one standard.

## 2. Is the layer adopted, authoritative, advisory or informational?

- **Director's Rule 1-2026** ("Frequent Transit and Major Transit Service Areas"), SDCI, joint rule with SPU; **status Active; effective 01/30/2026; published January 12, 2026; supersedes DR 3-2023**; type "Code Interpretation"; authority SMC 3.06.040; code reference 23.54.015.B; 3 pages. Source: SDCI Director's Rules viewer, `web.seattle.gov/DPD/DirRulesViewer/Rule.aspx?id=1-2026`; rule text `seattle.gov/dpd/codes/dr/Final DR 1-2026.pdf`.
- The Rule's **Purpose** is "to adopt maps indicating all areas located within" the frequent and major transit service areas. Its **Rule** section says: "The linked Frequent Transit Service Area layer and Major Transit Service Area layer show areas that are in the FTSA and MTSA", with a link to **`https://maps.seattle.gov/sdci-directors-rule`**.
- That link opens the **"SDCI Director's Rule Map Viewer"** (ArcGIS Experience `4acaeed4f66c489f8ea86e37d5fbbb61`, owner SDCI_SeattleCityGIS, public). Its web map ("SDCI Director's Rule Map - Transit Service Areas", item `946d7bdd7dd045f3b057156220c8d3b8`, "included in SDCI Director's Rule Map Viewer application for DR 1-2026") draws the layer **"Frequent Transit Service Area", item `0186c1e5d8534a60a40f415f1c5d57d4`, on `SDCI_Transit_Stop_Walksheds/FeatureServer/0`**.
- The catalog item `0186c1e5…` is described as: "Displays 'Frequent Transit Service Area' adopted by SDCI Director's Rule (DR 01-2026). Derived as a View from SDCI Transit Stop Walksheds layer." Its view definition (item data) is `TRANSITSTOPTYPE = 'Frequent'`, which is the filter the code applies.

**Classification: adopted and authoritative for the area it shows** (the Rule adopts "maps", links these layers as the map, and the code says the area is whatever the adopted map shows). It is not advisory in the sense the critical-area layers are. Its own license note disclaims accuracy of "placement or location of any map feature", which is the City's standard GIS disclaimer, not a statement that the map is informational; the Rule is what carries legal weight.

## 3. Does SDCI use this specific layer in permitting?

**Established:** SDCI published it as the map of the Rule; SDCI's Property Information Map lists "Frequent Transit Service Area (2026)" and a SDCI post (July 2025, Building Connections) points customers to "the City's GIS Map" layers for these areas. **Not established from public sources:** that a permit reviewer consults this exact layer, or how a reviewer treats a parcel at the edge. That is a question only SDCI can answer; Option A includes asking it.

## 4. Do the geographic definitions align with the regulatory requirement?

- The Rule's definition (1,320 ft from a frequent bus stop; 2,640 ft from a rail station) matches the two "Frequent" polygon sets in the layer: the service holds four features, "Frequent 1320", "Frequent 2640", "Major 1320", "Major 2640". The distances are **walking distance**, so the polygons are walksheds, not circles; I did not and cannot reproduce SDCI's network analysis.
- **Parcel rule.** DR 1-2026: "If any portion of a development site is within a mapped transit service area, the parking reduction and additional development capacity codes for that transit service area pertain to the whole development site." That sentence is limited to parking reductions and additional development capacity, and speaks of a "development site", not a lot. Whether a reduced **side setback** is within "additional development capacity" is not stated.
- The code's text uses "lot" ("lots under 5,000 square feet within frequent transit service areas"). The Rule's "any portion" language suggests a lot partly inside may qualify; it does not say so for setbacks.
- A lot covered by the union of two polygons, with neither containing it, is inside the area on any reading. The code treats that as unknown (see limitations).

## 5. Update cadence, effective dates, known limitations

- **Cadence (Rule):** "evaluated at least every two years and the maps updated, if warranted", with sooner updates or corrections at the Director's discretion. DR 3-2023 (the predecessor) had the same two-year evaluation text and was replaced after about 2 years and 9 months.
- **Dates:** layer data last edited **2025-12-10** (data edit 19:47 UTC, layer edit 20:19 UTC); Rule published 2026-01-12; **effective 2026-01-30**; catalog item modified 2026-01-21; web map modified 2026-08-03; viewer modified 2026-08-04. So the polygons were prepared seven weeks before adoption and have not changed since; a data edit after the Rule would be a correction the Rule allows.
- **Limitations:** (1) walksheds are derived; their inputs (route frequency by schedule, stop locations) change faster than the two-year cycle, so the map can lag the street; the Rule accepts that by design. (2) The old parcel-keyed layer (DR 3-2023) now requires a login ("Token Required", found 2026-12-08); the 2023 open-data entry says it "will be superseded". Anything still reading it is reading a withdrawn map. (3) Nothing in the public record says how the City handles a parcel straddling or touching the boundary for setbacks. (4) The City disclaims accuracy of feature placement.

## 6. Missing, ambiguous, stale or conflicting data

What the code does today (commit `d62b159`, plus later work), and what I recommend adding:

| Situation | Today | Recommended |
|---|---|---|
| Service unreachable, login demanded, bad response | Lookup fails; ADU says status "could not be determined"; no reduced setback | Same |
| Filtered layer returns no polygons (renamed, emptied) | Failure, never "not in the area" | Same |
| Lot wholly inside one polygon | In | In, with the source and Rule cited in the finding |
| Lot touches no polygon | Not in | Not in |
| Lot partly inside, touching only, or covered only by the union of polygons | Unknown | Unknown (conservative; see Option B) |
| Layer edited after 2025-12-10 | Not detected | **Add:** record the layer's last-edit date in the report's evidence and raise an operations alert when it changes from a pinned value, so a map update is noticed and reviewed |
| A newer Director's Rule supersedes 1-2026 | Not detected | **Add:** operations check of the Director's Rules viewer status for 1-2026 (active/superseded) |

## 7. Is there a more authoritative source?

No machine-readable source above this one is known. The **authority is the Director's Rule and its adopted map**, and the Rule designates this layer (through its link) as how the map is shown. The adopted map, the layer in the viewer, and the layer the code reads are the same data service. Upstream inputs (King County Metro and Sound Transit schedules and stops) are not the authority; the Rule's map is. If SDCI maintains an internal parcel-level determination, it is not published.

## 8. Options and consequences

Only a *grant* of the reduced 3 ft setback depends on this source; a "not in" or "unknown" result gives the standard 5 ft average / 3 ft minimum, which is the safer figure.

| | Option | Effect on customers | Regulatory risk | Residual work |
|---|---|---|---|---|
| **A (recommended)** | Keep the SDCI layer, wholly-inside-one-polygon only, add provenance and the freshness guard in section 6, and ask SDCI to confirm the layer and edge handling | Small lots well inside the area get the reduced setback result; edge lots stay "unknown" | Low: a false "in" needs the map itself to be wrong or a mis-read polygon; partial and touching lots never get the reduction | One SDCI email; small code and operations additions; documentation |
| B | A, plus treat "any portion inside" as inside, following the Rule's sentence | More lots get the reduction | Medium: the Rule's sentence is about parking and capacity, not setbacks; could grant a reduction SDCI would not | Needs SDCI's written confirmation first |
| C | Leave transit unchecked (always unknown) | Every small lot gets "could not be determined" and no reduction, as while the old layer was broken | Lowest | None, but the product withholds a real benefit and says "unknown" on lots where the map is clear |
| D | Wait for an SDCI parcel-level determination | As C until it exists | Lowest | May never exist publicly |

## 9. Recommendation

**Option A.** The source is the adopted map; the strict rule means the code only ever grants the reduction where the lot lies wholly inside; and the risk of the decision is confined to one standard. Before treating the question closed, send SDCI (via its "Send Us a Question" form) these questions: *(1) Is the "Frequent Transit Service Area" layer of the SDCI Director's Rule Map Viewer what permit reviewers use to decide whether a lot is "within" the area for the side setback in SMC 23.44.090 Table A? (2) How is a lot that is partly inside, or touching the boundary, treated for that setback? (3) Is there a change notice for map updates?* Their answers decide whether Option B is ever appropriate.

## Reviewer's escalation, for the record

Decision `42f7db75-e5de-44be-bdd8-f276cfd96119` (pass 3, model gpt-6.2-sol, commit `5767768`) escalated this as reserved: "Should the ADU screening leave frequent-transit eligibility unchecked when the adopted determination cannot be verified, or authorize the filtered SDCI walkshed view once the adopted source, the view's equivalence, and the City's treatment of partial, touching, and jointly covered parcels are documented?" This document supplies the documentation that question asks for: the adopted source and the view's equivalence are established above; the City's treatment of partial and touching parcels for setbacks is **not** published (hence the SDCI question). The reviewer's own recommendation was Option C. The decision remains the founder's.

## Primary sources

- Director's Rule 1-2026 — rule page `https://web.seattle.gov/DPD/DirRulesViewer/Rule.aspx?id=1-2026`; text `https://www.seattle.gov/dpd/codes/dr/Final%20DR%201-2026.pdf`; linked map `https://maps.seattle.gov/sdci-directors-rule`.
- Director's Rule 3-2023 (superseded) `https://www.seattle.gov/dpd/codes/dr/DR%203-2023.pdf`.
- SMC 23.44.090 Table A, 23.44.080.F, 23.44.050, 23.44.060, 23.42.022.G.1.c (Municode, `library.municode.com/wa/seattle/codes/municipal_code`, version 2026-11-30); SMC 23.84A.038 "T" and 23.54.015.B as cited by the Rule and SDCI's layer description.
- ArcGIS items: layer `0186c1e5d8534a60a40f415f1c5d57d4`; web map `946d7bdd7dd045f3b057156220c8d3b8`; viewer `4acaeed4f66c489f8ea86e37d5fbbb61`; service `services.arcgis.com/ZOyb2t4B0UYuYNYH/arcgis/rest/services/SDCI_Transit_Stop_Walksheds/FeatureServer/0` (edit dates read from its REST metadata).
- SDCI Building Connections, "Frequent Transit Service Area and Major Transit Stops", July 7, 2025 `https://buildingconnections.seattle.gov/2025/07/07/frequent-transit-service-area-and-major-transit-stops/`.
- City open-data and data.gov entries for the Frequent Transit Service Area (2023) and the 2026 layer.

*Limits of this investigation: no SDCI staff were consulted; the Rule PDF's text was recovered from a downloaded copy by a script (a few words in two definition sentences did not extract, but the quoted sentences above were read in full); I did not reproduce SDCI's walkshed analysis.*

## Founder decision and its consequences (2026-12-11)

**Decision (verbatim intent).** For this release, do not apply favorable transit-dependent setback reductions as definitive regulatory determinations until their applicability can be established with sufficient authoritative evidence. Retain the SDCI layer as a potential-eligibility indicator, clearly distinguished from verified applicability. Never represent an unchecked reduction as a definitive finding of ineligibility. Follow the existing governance process for any active rule change. Do not let the decision produce misleading physical-fit calculations later.

**Authoritative relationship (established above).** Director's Rule 1-2026 (SMC 3.06.040; code reference 23.54.015.B; effective 2026-01-30) adopts "maps indicating all areas located within" the frequent and major transit service areas and links `maps.seattle.gov/sdci-directors-rule`. That viewer draws the layer `0186c1e5d8534a60a40f415f1c5d57d4` ("Frequent Transit Service Area", a view of `SDCI_Transit_Stop_Walksheds` with `TRANSITSTOPTYPE = 'Frequent'`), the layer the code reads. So the layer is the adopted map as the City publishes it; what is not established is how SDCI applies it to an individual lot.

**Unresolved boundary interpretation.** (1) A lot partly inside, touching, or covered only by several polygons together: SMC 23.44.090 Table A says "lots under 5,000 square feet within frequent transit service areas" but does not say what "within" means for a lot at the edge; the Rule's "any portion of a development site" sentence is limited to parking reductions and additional development capacity and does not mention setbacks. (2) Whether SDCI reviewers use this layer for the side-setback determination at all. (3) Whether a later map update, or an SDCI determination on a specific lot, controls.

**What the code now does** (`evaluate-adu.ts`, `adu-types.ts`): `inFrequentTransitServiceArea` is documented as a potential-eligibility indicator only. On a Neighborhood Residential lot under 5,000 sq ft:
- the side-setback result **always uses the standard figures**; the reduced figure is never applied, so a distance that only the reduction would allow is a *verification item*, never a pass;
- a **separate item** "Frequent transit service area" states the map state — *inside* ("potentially eligible ... does not apply the reduction ... not a finding that the reduction is unavailable, and it is not one that it applies"), *not shown inside* ("not treated as eligible ... a reading of the map, not a determination by the City"), or *not determined* — and always asks the customer to confirm with SDCI;
- a distance short of even the smaller figure remains a definite failure (it fails under either figure).
Customer-facing consequence: a small lot that the map shows inside the area no longer receives a green side-setback result that depends on the reduction; it is told it may be eligible and to ask SDCI. No lot is told it is ineligible. Lots over 5,000 sq ft are unaffected. Shed/garage coverage bonuses that depend on the area remain "unknown" as before. No rule row changed, so no governance activation was needed.

**Exact question for SDCI** (submit through "Send Us a Question" at seattle.gov/sdci): *"SMC 23.44.090 Table A gives a reduced side setback and a 5-foot rear setback for lots under 5,000 square feet 'within frequent transit service areas'. Director's Rule 1-2026 adopts the Frequent Transit Service Area map at maps.seattle.gov/sdci-directors-rule. (1) Is that map the source SDCI uses to decide whether a lot is 'within' a frequent transit service area for these setbacks? (2) How is a lot treated when only part of it is inside the mapped area, when it only touches the boundary, or when it is covered only by several mapped polygons together — is the lot 'within' if any portion is, only if wholly inside, or by some other test? (3) Is a lot's status ever determined by SDCI on a case-by-case basis instead of from the map, and how would an applicant obtain that determination? (4) Does SDCI publish a notice when the map is updated between the two-year reviews?"*

**Evidence required to enable the reduction in future.** All of: (a) SDCI's written answer (or a published SDCI Tip/Director's Rule text) to questions 1 and 2; (b) the layer's current edit date and the Rule's active status verified at enablement time (the freshness guard in section 6); (c) an implementation that tests the lot against the union of all frequent polygons as one area, not one feature at a time, with edge/straddling/touching lots left unresolved unless (a) says otherwise; (d) a governed rule row or specification carrying the eligibility test and citation, approved through the existing lifecycle (Tier-1 approval, then founder activation); (e) independent review of that change.

**Guard for the later physical-fit engine.** The physical-fit/spatial-analysis engine must not read `inFrequentTransitServiceArea` to shrink a setback envelope. Until (a)–(e) hold it must compute envelopes from the standard figures and may show the reduced figure only as a labelled potential. This is also recorded in `aidlc-state.md` under launch gates.
