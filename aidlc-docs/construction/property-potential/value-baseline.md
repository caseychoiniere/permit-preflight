# Value baseline before any physical-fit assessment

*Measured 2026-12-08 at commit `1efa249`, so that a later change can be compared on the same parcels.*

Parcels: `tests/fixtures/property-value-parcels.json` (100 uniform random Seattle home parcels, and a separate holdout of 100). Rerun with `scripts/property-parcel-sweep.ts` then `scripts/property-value-metrics.ts`. City and county data change over time, so rerun the baseline commit as well if comparing much later.

| Measure | Sample | Holdout |
|---|---|---|
| Sold at the purchase gate | 100 | 99 |
| Distinct status patterns across the five projects | 9 | 9 |
| Share with the most common pattern (all five "no lot-level obstacle found") | 44% | 44% |
| Reports where the five projects get different statuses | 37% | 37% |
| Reports with no affirmative status for any project | 0% | 2% |
| Reports where the ADU needs verification | 29% | 28% |
| Median share of report text specific to the property (sentences found in at most 2 of 100 reports) | 9% | 9% |
| Reports with placement guidance | 0% | 0% |

Separately measured on the sample (2026-12-08, throwaway script, not part of the product): of 44 lots with no ADU obstacle, 7 had no spot 12 ft wide at 5 ft from every lot line and mapped building, and 10 none 16 ft wide.

The 9% figure was 11% before the corrections of 2026-12-08, which added standing sentences about what is not checked. Do not improve it by adding personalized but unhelpful text.
