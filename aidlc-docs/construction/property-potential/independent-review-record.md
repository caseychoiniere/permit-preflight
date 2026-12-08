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

## Passes 2 and 3 - not performed

Model `gpt-6.2-sol`; commit `4d5241c`. Both calls failed closed: the model returned `ESCALATE` with a non-empty `requiredChanges` array, which the reviewer's invariants reject. No findings were returned or recorded. The instructions state the array rule for APPROVE and REVISE but not for ESCALATE.
