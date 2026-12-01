/**
 * Property Development Potential assessment (pure): statuses summarize the facts attached to each opportunity; property-level answers are kept apart from
 * placement-level limits; unknowns are never turned into negative conclusions; coverage gaps are never read as "yes". Rules are built with the spec shapes
 * of the real ACTIVE rows (read from the database on 2026-12-01).
 */
import { describe, expect, it } from "vitest";
import { assessPropertyPotential, type PropertyPotentialInput } from "../../src/property-potential/assess.js";
import { PotentialStatus } from "../../src/property-potential/types.js";
import { buildPropertyPotentialView } from "../../src/property-potential/view.js";
import type { RegulatoryRule } from "../../src/regulatory-rule-governance/types.js";
import { singleZoneContext, splitZoneContext, unavailableZoneContext } from "../../src/zoning/context.js";
import type { CoreProjectType } from "../../src/zoning/core-claims.js";
import type { CriticalAreaFinding } from "../../src/spatial-analysis/types.js";

let n = 0;
function rule(project: CoreProjectType, zone: string, spec: Record<string, unknown>, subject = "rule"): RegulatoryRule {
  n += 1;
  return {
    id: `rule-${n}`,
    subject,
    applicableProjectType: project,
    applicableZone: zone,
    ruleSpecification: spec,
    citation: { smcSections: ["23.44.000"] },
    lifecycleState: "ACTIVE",
    tier: "TIER_1",
    caveats: [],
    testCases: [],
    verificationHistory: [],
    isTestOnlyFixture: true,
    acceptedEvidenceQuality: ["AUTHORITATIVE"],
  } as RegulatoryRule;
}

const NR_ADU = [
  rule("adu", "NR", { ruleType: "ADU_A1_COUNT_AND_DENSITY", maxAdusPerLot: 2, midLotMaxSqFt: 7500, lotSqFtPerUnit: 1250, midLotMaxUnits: 6, smallLotMaxSqFt: 5000, smallLotMaxUnits: 4, roundUpFractionOver: 0.85 }),
  rule("adu", "NR", { ruleType: "ADU_A2_SIZE_LIMIT", maxSqFtUpToTwoBedrooms: 1000, bikeParkingExclusionSqFt: 35, maxSqFtThreePlusBedrooms: 1200 }),
  rule("adu", "NR", { ruleType: "ADU_A3_SETBACKS", rearFt: 5, frontFt: 15, sideMinFt: 3, sideAverageFt: 5 }),
  rule("adu", "NR", { ruleType: "ADU_A4_SEPARATION", minFt: 5, mappingToleranceFt: 2 }),
  rule("adu", "NR", { ruleType: "ADU_A5_HEIGHT", maxFt: 32, treeRetentionMaxFt: 42, pitchedRoofRidgeAllowanceFt: 5 }),
  rule("adu", "NR", { ruleType: "ADU_A6_LOT_COVERAGE", maxPercent: 50 }),
  rule("adu", "NR", { ruleType: "ADU_A7_FLOOR_AREA_RATIO", bands: [{ far: 0.6, overSqFtPerUnit: 4000 }, { far: 0.8, overSqFtPerUnit: 2200 }, { far: 1, overSqFtPerUnit: 1600 }], denserFar: 1.6, smallLotAreaSqFt: 5000, smallLotMinChargeableSqFt: 2500 }),
];
const NR_ACCESSORY = (project: CoreProjectType) => [
  rule(project, "NR", { ruleType: "HEIGHT_LIMIT", maxFt: 12 }), // a core claim (height); its limit is not read as a limit row, so none is shown
  rule(project, "NR", { ruleType: "REAR_SETBACK", minFt: 5, mappingToleranceFt: 2, minFtIfAlleyAdjacent: 0 }),
  rule(project, "NR", { ruleType: "SIDE_FRONT_SETBACK_STANDARD", frontFt: 15, sideMinFt: 3, sideAverageFt: 5, frontReducedFt: 10, mappingToleranceFt: 2 }),
];
const NR_RULES: Record<CoreProjectType, RegulatoryRule[]> = {
  adu: NR_ADU,
  garage: [...NR_ACCESSORY("garage"), rule("garage", "NR", { ruleType: "GARAGE_SEPARATION", inSetbackMinFt: 3, betweenStructuresMinFt: 5 })],
  shed: [...NR_ACCESSORY("shed"), rule("shed", "NR", { ruleType: "DWELLING_SEPARATION", minFt: 3, mappingToleranceFt: 2 })],
  deck: [rule("deck", "NR", { ruleType: "DECK_D1_SETBACK_HEIGHT_ALLOWANCE", allowedInSetbackMaxIn: 18, rearSetbackAllowance: {} })],
  fence: [rule("fence", "NR", { ruleType: "FENCE_F1_HEIGHT_LIMIT_STANDARD", maxFt: 6, absoluteMaxFt: 8 }), rule("fence", "NR", { ruleType: "FENCE_F2_HEIGHT_LIMIT_FRONT_STREET_SIDE", maxFt: 4, absoluteMaxFt: 6 })],
};
const LR_RULES: Record<CoreProjectType, RegulatoryRule[]> = {
  ...NR_RULES,
  adu: [
    rule("adu", "LR", { ruleType: "ADU_MF_COUNT", maxAdusPerLot: 2 }),
    rule("adu", "LR", { ruleType: "ADU_A2_SIZE_LIMIT", maxSqFtUpToTwoBedrooms: 1000, maxSqFtThreePlusBedrooms: 1200, bikeParkingExclusionSqFt: 35 }),
    rule("adu", "LR", { ruleType: "ADU_A3_SETBACKS", rearFt: 7, frontFt: 7, sideMinFt: 5, citation: "SMC 23.45.518" }),
    rule("adu", "LR", { ruleType: "ADU_MF_FAR", far: 1.3, zoneText: "A Lowrise 1 zone" }),
    rule("adu", "LR", { ruleType: "ADU_MF_NO_LOT_COVERAGE_LIMIT", statement: "none" }),
    rule("adu", "LR", { ruleType: "ADU_A5_HEIGHT", maxFt: 32, treeRetentionMaxFt: 32, pitchedRoofRidgeAllowanceFt: 5 }),
  ],
  garage: [rule("garage", "MULTIFAMILY", { ruleType: "MF_ACC_SETBACKS", front: { minFt: 5, averageFt: 7 }, sideMinFt: 5, placementCitation: "SMC 23.45.518.H.1" }), rule("garage", "MULTIFAMILY", { ruleType: "MF_ACC_HEIGHT", inSetbackMaxFt: 12, citation: "SMC 23.45.514.C" })],
  shed: [rule("shed", "MULTIFAMILY", { ruleType: "MF_ACC_SETBACKS", front: { minFt: 5, averageFt: 7 }, sideMinFt: 5, placementCitation: "SMC 23.45.518.H.1" }), rule("shed", "MULTIFAMILY", { ruleType: "MF_ACC_HEIGHT", inSetbackMaxFt: 12, citation: "SMC 23.45.514.C" })],
};

const EXISTING = { buildingCount: 2, mappedFootprintSqFt: 1500, caveat: "roof outlines over-count" };
const base = (over: Partial<PropertyPotentialInput> = {}): PropertyPotentialInput => ({ parcelId: "123", zoning: singleZoneContext("NR"), lotAreaSqFt: 6000, existing: EXISTING, ecaFindings: [], rulesByProject: NR_RULES, ...over });
const byType = (r: ReturnType<typeof assessPropertyPotential>, t: string) => r.opportunities.find((o) => o.type === t)!;
const eca = (hazardType: string, mappedIntersectionResult: "INTERSECTS" | "NO_INTERSECTION" | "INDETERMINATE"): CriticalAreaFinding => ({ hazardType, mappedIntersectionResult, advisoryStatus: "ADVISORY_ONLY", toleranceBasis: "test" }) as CriticalAreaFinding;

describe("shape and ordering", () => {
  const r = assessPropertyPotential(base());
  it("covers every opportunity, ADU first, and keeps the parcel id (the key saved properties and comparison will use)", () => {
    expect(r.opportunities.map((o) => o.type)).toEqual(["adu", "garage", "shed", "deck", "fence"]);
    expect(r.parcelId).toBe("123");
    expect(r.version).toBe(1);
  });
  it("the status counts add up, and rule versions are exactly the rule rows limits were read from", () => {
    expect(Object.values(r.statusCounts).reduce((a, b) => a + b, 0)).toBe(5);
    const ids = new Set(Object.values(NR_RULES).flat().map((x) => x.id));
    expect(r.ruleVersionsUsed.length).toBeGreaterThan(0);
    for (const id of r.ruleVersionsUsed) expect(ids.has(id)).toBe(true);
  });
  it("is pure and deterministic", () => {
    expect(assessPropertyPotential(base())).toEqual(assessPropertyPotential(base()));
  });
});

describe("a clean property", () => {
  const r = assessPropertyPotential(base());
  it("every supported opportunity is a strong candidate and says exact feasibility depends on placement", () => {
    for (const o of r.opportunities) {
      expect(o.status).toBe(PotentialStatus.STRONG_CANDIDATE);
      expect(o.summary).toMatch(/depends on placement/);
    }
  });
  it("lot-level answers are real arithmetic on rule figures: coverage limit, headroom lower bound, density, floor area", () => {
    const adu = byType(r, "adu");
    expect(adu.favorable.map((f) => f.text).join(" ")).toMatch(/up to 4 dwelling units in total/); // 6000 / 1250 = 4.8 -> rounds up over .85? 4.8 -> 4 + (0.8 > 0.85 ? 1 : 0) = 4
    expect(adu.favorable.map((f) => f.text).join(" ")).toMatch(/Lot coverage may not exceed 50% of the lot \(3,000 sq ft here\).*1,500 sq ft.*at least about 1,500 sq ft of lot-coverage room/);
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/floor area ratio limit with one ADU is about 4,800 sq ft/); // per unit 3000 -> band 0.8 -> 4800
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/footprints alone are about 1,500 sq ft \(31% of that limit\)/);
  });
  it("placement-dependent limits are flagged and never judged; non-placement limits are not flagged", () => {
    const adu = byType(r, "adu");
    expect(adu.limits.find((l) => l.label === "ADU setbacks")).toMatchObject({ placementDependent: true, value: "front 15 ft, rear 5 ft, side 3 ft minimum" });
    expect(adu.limits.find((l) => l.label === "ADU separation from the house")?.placementDependent).toBe(true);
    expect(adu.limits.find((l) => l.label === "Maximum ADU size")?.placementDependent).toBe(false);
    for (const o of r.opportunities) for (const f of [...o.favorable, ...o.constraints, ...o.unresolved]) expect(f.text).not.toMatch(/\bis \d+(\.\d+)? ft from\b/);
  });
  it("each unresolved placement caveat is stated once for the report, not under every opportunity", () => {
    for (const o of r.opportunities) expect(o.unresolved.some((f) => /depends on exactly where/.test(f.text))).toBe(false);
    expect(r.verificationItems.filter((v) => /screen that specific design/.test(v))).toHaveLength(1);
    expect(r.coverageLimitations.some((l) => /depend on exactly where a structure would stand/.test(l))).toBe(true);
  });
  it("what to investigate: most consequential first, the standing advisory last, each once", () => {
    expect(r.verificationItems[r.verificationItems.length - 1]).toMatch(/critical-area maps are advisory/);
    expect(new Set(r.verificationItems).size).toBe(r.verificationItems.length);
  });
});

describe("constraints are surfaced, never hidden, and never overstated", () => {
  it("a mapped critical area makes every opportunity 'possible with constraints' and is stated once as a property constraint", () => {
    const r = assessPropertyPotential(base({ ecaFindings: [eca("STEEP_SLOPE", "INTERSECTS"), eca("WETLAND", "NO_INTERSECTION")] }));
    expect(r.propertyConstraints).toHaveLength(1);
    expect(r.propertyConstraints[0]!.text).toMatch(/steep slope area intersects this property/);
    expect(r.overview.mappedConstraints).toHaveLength(1);
    for (const o of r.opportunities) expect(o.status).toBe(PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
    expect(r.verificationItems[0]).toMatch(/Ask SDCI how the mapped critical area/);
  });
  it("an indeterminate mapping is unresolved, not a mapped constraint", () => {
    const r = assessPropertyPotential(base({ ecaFindings: [eca("LANDSLIDE", "INDETERMINATE")] }));
    expect(r.overview.mappedConstraints).toHaveLength(0);
    expect(r.propertyConstraints[0]!.text).toMatch(/could not confidently place/);
    expect(byType(r, "adu").unresolved.some((f) => /indeterminate/.test(f.text))).toBe(true);
  });
  it("existing coverage at or past the limit is 'may already be at the limit' (outlines over-count), not a definite obstacle", () => {
    const r = assessPropertyPotential(base({ lotAreaSqFt: 3000, existing: { ...EXISTING, mappedFootprintSqFt: 1700 } }));
    const adu = byType(r, "adu");
    expect(adu.status).toBe(PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
    expect(adu.constraints.map((f) => f.text).join(" ")).toMatch(/at or past the limit.*over-count/);
  });
  it("only coverage far beyond anything outline over-counting could explain is a major constraint", () => {
    const r = assessPropertyPotential(base({ lotAreaSqFt: 3000, existing: { ...EXISTING, mappedFootprintSqFt: 2400 } })); // 160% of the 1,500 sq ft limit
    expect(byType(r, "adu").status).toBe(PotentialStatus.MAJOR_CONSTRAINT_IDENTIFIED);
    expect(byType(r, "adu").summary).toMatch(/more than outline over-counting could explain/);
    expect(byType(r, "fence").status).toBe(PotentialStatus.STRONG_CANDIDATE); // coverage is an ADU claim: other projects are unaffected
    expect(r.statusCounts.MAJOR_CONSTRAINT_IDENTIFIED).toBe(1);
  });
  it("a lot too small for even a house plus one ADU, with no allowance that covers it, is a major constraint", () => {
    // The real rule allows up to 4 units on any lot under 5,000 sq ft (conditionally), so this only arises if the allowance is withdrawn from the rule.
    const noAllowance = NR_ADU.map((x) => ((x.ruleSpecification as { ruleType: string }).ruleType === "ADU_A1_COUNT_AND_DENSITY" ? rule("adu", "NR", { ...x.ruleSpecification, smallLotMaxUnits: 1, midLotMaxUnits: 1 }) : x));
    const r = assessPropertyPotential(base({ lotAreaSqFt: 1500, existing: { ...EXISTING, mappedFootprintSqFt: 300 }, rulesByProject: { ...NR_RULES, adu: noAllowance } }));
    expect(byType(r, "adu").status).toBe(PotentialStatus.MAJOR_CONSTRAINT_IDENTIFIED);
    expect(byType(r, "adu").summary).toMatch(/supports 1 dwelling unit by the density formula/);
  });
  it("a small lot that only qualifies under the conditional small-lot allowance is unresolved, not a failure", () => {
    const r = assessPropertyPotential(base({ lotAreaSqFt: 1900, existing: { ...EXISTING, mappedFootprintSqFt: 400 } }));
    const adu = byType(r, "adu");
    expect(adu.status).not.toBe(PotentialStatus.MAJOR_CONSTRAINT_IDENTIFIED);
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/up to 4 units, which requires that the lot contain no critical-area land/);
  });
  it("floor area that the mapped footprints alone already half-use downgrades 'strong' to 'possible, with constraints'", () => {
    const r = assessPropertyPotential(base({ lotAreaSqFt: 6000, existing: { ...EXISTING, mappedFootprintSqFt: 2500 } })); // FAR cap 4,800; coverage still has room
    expect(byType(r, "adu").status).toBe(PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
    expect(byType(r, "adu").constraints.map((f) => f.text).join(" ")).toMatch(/Floor area may be limited/);
  });
  it("overlays are noted as outside coverage and keep the status honest", () => {
    const r = assessPropertyPotential(base({ zoning: singleZoneContext("NR", { overlays: { historicDistrict: true } }) }));
    expect(r.overview.overlayNotes).toEqual(["a historic district"]);
    expect(r.coverageLimitations.some((l) => /overlays and districts/.test(l))).toBe(true);
    for (const o of r.opportunities) expect(o.status).toBe(PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
  });
});

describe("unknowns stay unknown", () => {
  it("no lot area: needs verification, never a fabricated 0 or a failure", () => {
    const r = assessPropertyPotential(base({ lotAreaSqFt: undefined }));
    const adu = byType(r, "adu");
    expect(adu.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/lot area could not be computed/);
    expect(r.overview.lotAreaSqFt).toBeUndefined();
    // Only the ADU rests on the lot area: a fence or a deck is not made "unverified" by its absence.
    expect(byType(r, "fence").status).toBe(PotentialStatus.STRONG_CANDIDATE);
    expect(byType(r, "deck").unresolved.some((f) => /lot area/.test(f.text))).toBe(false);
  });
  it("no building outlines: coverage and floor area are unresolved with the reason, the rest still assessed", () => {
    const r = assessPropertyPotential(base({ existing: undefined, existingUnavailableReason: "Seattle's building outlines could not be retrieved for this parcel" }));
    expect(r.overview.existing).toEqual({ available: false, unavailableReason: "Seattle's building outlines could not be retrieved for this parcel" });
    const adu = byType(r, "adu");
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/building outlines could not be retrieved.*room left could not be checked/);
    expect(adu.status).not.toBe(PotentialStatus.MAJOR_CONSTRAINT_IDENTIFIED);
    expect(r.verificationItems.some((v) => /Confirm the existing buildings/.test(v))).toBe(true);
  });
  it("no critical-area data: it is stated as unknown (never 'none mapped'), is a top verification item, and a clean map is stated as advisory only", () => {
    const r = assessPropertyPotential(base({ ecaFindings: undefined }));
    expect(r.propertyConstraints).toEqual([]);
    expect(r.overview.mappedConstraints).toEqual([]);
    expect(r.overview.mappedConstraintsChecked).toBe(false);
    expect(buildPropertyPotentialView(r).overview.find((o) => o.label === "Mapped critical areas")?.value).toMatch(/Could not be retrieved/);
    expect(r.verificationItems[0]).toMatch(/critical-area maps could not be retrieved/);
    expect(r.coverageLimitations.some((l) => /could not be retrieved.*nothing is stated about what is mapped/.test(l))).toBe(true);
    // ...whereas a retrieved, clean result is "none mapped, advisory".
    const clean = assessPropertyPotential(base({ ecaFindings: [] }));
    expect(clean.overview.mappedConstraintsChecked).toBe(true);
    expect(buildPropertyPotentialView(clean).overview.find((o) => o.label === "Mapped critical areas")?.value).toBe("None mapped (the maps are advisory)");
  });
  it("zoning unavailable: every opportunity needs verification and says zoning must be established; none is called possible", () => {
    const r = assessPropertyPotential(base({ zoning: unavailableZoneContext() }));
    for (const o of r.opportunities) expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    expect(r.overview.zoning.status).toBe("UNAVAILABLE");
    expect(r.opportunities.every((o) => !o.drillDown.available)).toBe(true);
  });
});

describe("coverage limits are never read as 'yes' (or as 'no')", () => {
  it("a zone Permit Preflight does not cover: not yet supported, with the statement that it says nothing about possibility", () => {
    const r = assessPropertyPotential(base({ zoning: singleZoneContext("SM-UP 85"), rulesByProject: { adu: [], garage: [], shed: [], deck: [], fence: [] } }));
    for (const o of r.opportunities) {
      expect(o.status).toBe(PotentialStatus.NOT_YET_SUPPORTED);
      expect(o.summary).toMatch(/says nothing about whether it is possible/);
      expect(o.drillDown.available).toBe(false);
    }
    expect(r.coverageLimitations.filter((l) => /does not yet cover/.test(l))).toHaveLength(5);
    expect(r.ruleVersionsUsed).toEqual([]);
  });
  it("industrial-buffer ADUs are not applicable (source-verified); the rest are assessed as the zone allows", () => {
    const r = assessPropertyPotential(base({ zoning: singleZoneContext("IB U/45"), rulesByProject: { adu: [], garage: [], shed: [], deck: [], fence: [] } }));
    expect(byType(r, "adu").status).toBe(PotentialStatus.NOT_APPLICABLE);
    expect(byType(r, "garage").status).toBe(PotentialStatus.NOT_YET_SUPPORTED);
  });
  it("a split zone states ONE unresolved fact for the differing standards, not one line per standard", () => {
    const r = assessPropertyPotential(base({ zoning: splitZoneContext([["NR", 0.6], ["LR1 (M)", 0.4]]), rulesByProject: { ...NR_RULES, adu: [...NR_ADU, ...LR_RULES.adu] } }));
    const adu = byType(r, "adu");
    expect(adu.status).toBe(PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
    expect(adu.unresolved.filter((f) => /more than one zone/.test(f.text))).toHaveLength(1);
    expect(r.propertyConstraints.map((f) => f.text).join(" ")).toMatch(/more than one zone \(NR, 60%; LR1 \(M\), 40%\)/);
    expect(r.overview.zoning.designations.map((d) => d.label)).toEqual(["NR", "LR1 (M)"]);
  });
  it("Lowrise: no lot-coverage percentage and no density-by-area limit are stated as such; FAR is arithmetic on the rule's figure", () => {
    const r = assessPropertyPotential(base({ zoning: singleZoneContext("LR1 (M)"), rulesByProject: LR_RULES, lotAreaSqFt: 5000 }));
    const adu = byType(r, "adu");
    expect(adu.limits.find((l) => l.label === "Number of ADUs")?.value).toMatch(/no limit on dwelling units by lot area/);
    expect(adu.limits.map((l) => l.label)).toContain("Lot coverage");
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/1\.3 times the lot, about 6,500 sq ft/);
  });
});

describe("a rule row with an unexpected spec never breaks the report", () => {
  it("contributes no limit and no error", () => {
    const bad = rule("adu", "NR", { ruleType: "ADU_A5_HEIGHT", maxFt: "tall" as unknown as number });
    const r = assessPropertyPotential(base({ rulesByProject: { ...NR_RULES, adu: [...NR_ADU.filter((x) => (x.ruleSpecification as { ruleType: string }).ruleType !== "ADU_A5_HEIGHT"), bad] } }));
    expect(byType(r, "adu").limits.some((l) => l.label === "ADU height limit")).toBe(false);
    expect(byType(r, "adu").status).toBe(PotentialStatus.STRONG_CANDIDATE);
  });
});
