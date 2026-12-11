# 2026-12-11 — ADU at an alley: is the governed "no rear setback" result supported?

**Status**: RECONCILED — the governed interpretation is directly supported by the Code's text; **retained**. No reserved question remains. Independent review (round 4) has not yet seen this; it is not declared resolved by this document. Founder preference (2026-12-11 directive, item 2): retain it if demonstrably supported; do not reopen governed interpretations merely to satisfy an unsupported objection.

## The reviewer's objection (decision `7e22ad5e`, finding 7)
"The ADU now mentions Chapter 23.53 at an alley, but the finding still says 'no rear setback is required' under a generic KNOWN/PASS label. The ordinary non-alley branch also does not consider the reduced NR rear standard described in the supplied source investigation." Earlier (`42f7db75`) the concern was whether a zero rear setback can be a KNOWN/PASS at all.

## Primary-source evidence (Seattle Municipal Code, Municode, version dated 2026-11-30, read 2026-12-11)
- **SMC 23.44.090, Table A, "Rear":** "Lots with one or two principal dwelling units not abutting an alley: 15 feet; … Lots under 5,000 square feet within frequent transit service areas: 5 feet; **If the rear setback abuts an alley, no rear setback is required.**"
- **Footnote 3 to Table A:** "The rear setback for accessory dwelling units is 5 feet, **except that, if the rear setback abuts an alley, no rear setback is required.**"
- **SMC 23.44.090.C ("Other setback requirements"):** "Additional structure setbacks may be required in order to meet the provisions of Chapter 23.53."
- Governed row: `4275a4ae-0061-44a7-aa50-a1079858db15` (ADU_A3_SETBACKS, NR; `rearAlleyFt: 0`; cites SMC 23.44.090.A Table A and footnote 3), documented in `construction/unit-11-adus/research-findings.md` line 35 and `slice-status.md`.

## Reconciliation
1. **Is zero supported?** Yes. The Code states it twice, for the lot generally and for ADUs specifically. The governed row reproduces it exactly. The result is the *zoning* setback the Code states, and the finding says so (the Code's own limitation is 23.44.090.C).
2. **Is KNOWN/PASS the right classification?** Yes for what is claimed: that Table A requires no rear setback where the rear abuts an alley. The *separate* possibility that Chapter 23.53 adds a setback is a different standard the Code itself carves out in subsection C; classifying the zoning result as REQUIRES_VERIFICATION because another chapter might add a requirement would apply a blanket downgrade the screening does not apply to any other standard (every KNOWN/PASS in these reports is subject to other chapters). The reviewer's alternative (verification at the rear-setback level) is a classification-semantics change and is not adopted.
3. **Does the disclosure contradict the favorable determination?** It did not contradict it, but it was generic ("alleys can carry further requirements under Chapter 23.53"). It now names the controlling provision: *"This is the zoning setback only: SMC 23.44.090.C says additional structure setbacks may be required to meet Chapter 23.53 (street and alley improvement standards), which this screening does not evaluate, so confirm with SDCI before relying on a zero setback at the alley."* The favorable result and its limit are stated together.
4. **The "reduced NR rear standard" point.** Table A's reduced rear setback (5 ft for lots under 5,000 sq ft within frequent transit service areas) equals the ADU rear setback already applied (footnote 3: 5 ft). A transit-dependent rear reduction therefore changes nothing for an ADU, so the rear result needs no transit disclosure. (Note this reading is of the Code's text; it does not rely on the SDCI layer.)
5. **What was not changed:** the governed row, its approval state, the classification, and the evaluator logic. Only the disclosure sentence (and its test) changed.

## Residual (not a conflict)
Chapter 23.53 itself is not evaluated by any product. That is a stated limitation, not a disagreement about the interpretation. If the founder later wants alley-improvement requirements screened, that is new scope.
