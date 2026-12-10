/**
 * Property Development Potential assessment (pure): statuses summarize the facts attached to each opportunity; property-level answers are kept apart from
 * placement-level limits; unknowns are never turned into negative or favorable conclusions; coverage gaps are never read as "yes". The rules are a snapshot of
 * the real ACTIVE rows (tests/fixtures/active-rules-snapshot.json), so limit sentences and citations are checked against what the rules actually say.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assessPropertyPotential, type PropertyPotentialInput } from "../../src/property-potential/assess.js";
import { citationOf } from "../../src/property-potential/limits.js";
import { PotentialStatus } from "../../src/property-potential/types.js";
import { buildPropertyPotentialView } from "../../src/property-potential/view.js";
import type { RegulatoryRule } from "../../src/regulatory-rule-governance/types.js";
import { singleZoneContext, splitZoneContext, unavailableZoneContext } from "../../src/zoning/context.js";
import type { CoreProjectType } from "../../src/zoning/core-claims.js";
import type { CriticalAreaFinding } from "../../src/spatial-analysis/types.js";

/** The ACTIVE rule rows (specification and cited sections), read from the database: the report is checked against what the rules actually say. */
const SNAPSHOT = (JSON.parse(readFileSync(new URL("../fixtures/active-rules-snapshot.json", import.meta.url), "utf8")) as { rules: Array<Record<string, unknown>> }).rules.map(
  (r) => ({ ...r, lifecycleState: "ACTIVE", caveats: [], testCases: [], verificationHistory: [], isTestOnlyFixture: true }) as unknown as RegulatoryRule
);
const PROJECTS: CoreProjectType[] = ["adu", "garage", "shed", "deck", "fence"];
const REAL = Object.fromEntries(PROJECTS.map((p) => [p, SNAPSHOT.filter((r) => (r as unknown as { applicableProjectType: string }).applicableProjectType === p)])) as Record<CoreProjectType, RegulatoryRule[]>;
const NO_RULES: Record<CoreProjectType, RegulatoryRule[]> = { adu: [], garage: [], shed: [], deck: [], fence: [] };
const typeOf = (r: RegulatoryRule) => (r.ruleSpecification as { ruleType: string }).ruleType;

const EXISTING = { buildingCount: 2, mappedFootprintSqFt: 1500, caveat: "roof outlines over-count" };
const base = (over: Partial<PropertyPotentialInput> = {}): PropertyPotentialInput => ({ parcelId: "123", zoning: singleZoneContext("NR"), lotAreaSqFt: 6000, existing: EXISTING, ecaFindings: [], landmarkChecked: true, presentUse: { kind: "HOME", label: "Single Family(Res Use/Zone)" }, rulesByProject: REAL, ...over });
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
    const ids = new Set(Object.values(REAL).flat().map((x) => x.id));
    expect(r.ruleVersionsUsed.length).toBeGreaterThan(0);
    for (const id of r.ruleVersionsUsed) expect(ids.has(id)).toBe(true);
  });
  it("is pure and deterministic", () => {
    expect(assessPropertyPotential(base())).toEqual(assessPropertyPotential(base()));
  });
});

describe("a clean property", () => {
  const r = assessPropertyPotential(base());
  it("every supported opportunity has no lot-level obstacle and says whether it fits was not checked", () => {
    for (const o of r.opportunities) {
      expect(o.status).toBe(PotentialStatus.STRONG_CANDIDATE);
      expect(o.summary).toMatch(o.type === "fence" ? /Where it would run was not checked/ : /Whether it would fit on this lot was not checked/);
      expect(o.summary).not.toMatch(/stands in the way|detached or attached/);
    }
  });
  it("lot-level answers are real arithmetic on rule figures: coverage limit and room by the mapped estimate, density, floor area", () => {
    const adu = byType(r, "adu");
    const favorable = adu.favorable.map((f) => f.text).join(" ");
    expect(favorable).toMatch(/up to 4 dwelling units in total/); // 6000 / 1250 = 4.8; the .8 does not round up
    expect(favorable).toMatch(/generally not exceed 50% of the lot \(3,000 sq ft here, less any excluded critical-area land\).*about 1,500 sq ft \(25%\), leaving about 1,500 sq ft of room by that estimate/);
    expect(favorable).not.toMatch(/at least about/);
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/floor area ratio limit with one ADU is 0\.8 times the lot, about 4,800 sq ft/); // per unit 3000 -> band 0.8
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/footprints alone are about 1,500 sq ft \(31% of that limit\)/);
  });
  it("lot coverage is assessed for every project it governs, not only ADUs; a fence has none", () => {
    for (const t of ["adu", "garage", "shed"]) expect(byType(r, t).favorable.some((f) => /Lot coverage may generally not exceed/.test(f.text))).toBe(true);
    expect(byType(r, "fence").favorable.some((f) => /Lot coverage/.test(f.text))).toBe(false);
  });
  it("placement-dependent limits are flagged and never judged; non-placement limits are not flagged", () => {
    const adu = byType(r, "adu");
    expect(adu.limits.find((l) => l.label === "ADU setbacks")).toMatchObject({ placementDependent: true });
    expect(adu.limits.find((l) => l.label === "ADU separation from other structures")?.placementDependent).toBe(true);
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
  it("a mapped critical area is stated once as a property constraint, and no opportunity stays a strong candidate", () => {
    const r = assessPropertyPotential(base({ ecaFindings: [eca("liquefaction", "INTERSECTS"), eca("wetland", "NO_INTERSECTION")] }));
    expect(r.propertyConstraints).toHaveLength(1);
    expect(r.propertyConstraints[0]!.text).toMatch(/liquefaction area intersects this property/);
    expect(r.overview.mappedConstraints).toHaveLength(1);
    for (const o of r.opportunities) {
      expect(o.status).toBe(PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
      // The same line under every project says why it is there and what is mapped, so it does not read as a mistake.
      expect(o.constraints.map((f) => f.text).join(" ")).toMatch(/Applies to the whole property, so it appears under every project: Seattle's critical-area maps mark it for liquefaction\./);
    }
    expect(buildPropertyPotentialView(r).headline[1]!.text).toMatch(/mark this property for liquefaction\. That applies to the whole property/);
    expect(r.verificationItems[0]).toMatch(/Ask SDCI how the mapped critical area/);
  });
  it("a mapped critical area of a kind left out of the counted lot area: density and coverage room are not presented as favorable", () => {
    const r = assessPropertyPotential(base({ ecaFindings: [eca("steep_slope", "INTERSECTS")] }));
    for (const t of ["adu", "garage", "shed"]) {
      const o = byType(r, t);
      expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
      expect(o.summary).toMatch(/how much of the lot area counts once critical areas are taken out/);
      expect(o.favorable.some((f) => /sq ft of room|dwelling units in total/.test(f.text))).toBe(false);
      expect(o.unresolved.some((f) => /only if the whole lot counted/.test(f.text))).toBe(true);
    }
    expect(byType(r, "fence").status).toBe(PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
  });
  it("an indeterminate mapping is unresolved, not a mapped constraint, and rules out an affirmative status", () => {
    const r = assessPropertyPotential(base({ ecaFindings: [{ ...eca("liquefaction", "INDETERMINATE"), individualLayerResult: true }] })); // answered, but at the edge
    expect(r.overview.mappedConstraints).toHaveLength(0);
    expect(r.propertyConstraints[0]!.text).toMatch(/could not confidently place/);
    expect(byType(r, "adu").unresolved.some((f) => /indeterminate/.test(f.text))).toBe(true);
    for (const o of r.opportunities) expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
  });
  it("mapped coverage over 50%: stated as appearing over, never a definite obstacle; an ADU may still be possible without adding coverage", () => {
    const r = assessPropertyPotential(base({ lotAreaSqFt: 3000, existing: { ...EXISTING, mappedFootprintSqFt: 1700 } }));
    const adu = byType(r, "adu");
    expect(adu.status).toBe(PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
    expect(adu.summary).toMatch(/inside the existing house, or converting an existing building without enlarging it, adds no lot coverage/);
    // The 60% figure is stated only where a rule row establishes it (the shed set); the ADU row carries 50% alone.
    expect(adu.constraints.map((f) => f.text).join(" ")).toMatch(/appears to be over that limit; whether a higher allowance applies to this development is not determined here.*confirm with a survey/);
    expect(JSON.stringify(adu.constraints)).not.toMatch(/60%/);
    expect(byType(r, "shed").constraints.map((f) => f.text).join(" ")).toMatch(/appears to be over that limit; a 60% limit applies only to certain developments/);
    for (const t of ["shed", "garage"]) {
      expect(byType(r, t).status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
      expect(byType(r, t).summary).toMatch(/appear to already be over the lot-coverage limit/);
    }
    expect(byType(r, "deck").status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    expect(byType(r, "deck").summary).toMatch(/whether a deck high enough to count toward lot coverage is allowed was not established/);
    expect(byType(r, "fence").status).toBe(PotentialStatus.STRONG_CANDIDATE);
    expect(r.difficulties).toHaveLength(1);
    expect(buildPropertyPotentialView(r).headline[1]!.text).toMatch(/appear to be over the lot-coverage limit/);
  });
  it("however large the mapped outlines are, they alone never produce a major constraint", () => {
    for (const mappedFootprintSqFt of [1600, 1900, 2400, 3000, 6000]) {
      const r = assessPropertyPotential(base({ lotAreaSqFt: 3000, existing: { ...EXISTING, mappedFootprintSqFt } }));
      expect(r.statusCounts.MAJOR_CONSTRAINT_IDENTIFIED).toBe(0);
      expect(r.statusCounts.STRONG_CANDIDATE).toBe(1); // the fence
    }
    const far = assessPropertyPotential(base({ lotAreaSqFt: 3000, existing: { ...EXISTING, mappedFootprintSqFt: 2400 } }));
    expect(byType(far, "shed").constraints.map((f) => f.text).join(" ")).toMatch(/also over the 60% limit/);
  });
  it("a lot too small for even a house plus one ADU, with no allowance that covers it, is a major constraint", () => {
    // The real rule allows up to 4 units on any lot under 5,000 sq ft (conditionally), so this only arises if the allowance is withdrawn from the rule.
    const noAllowance = REAL.adu.map((x) => (typeOf(x) === "ADU_A1_COUNT_AND_DENSITY" ? ({ ...x, ruleSpecification: { ...x.ruleSpecification, smallLotMaxUnits: 1, midLotMaxUnits: 1 } } as RegulatoryRule) : x));
    const r = assessPropertyPotential(base({ lotAreaSqFt: 1500, existing: { ...EXISTING, mappedFootprintSqFt: 300 }, rulesByProject: { ...REAL, adu: noAllowance } }));
    expect(byType(r, "adu").status).toBe(PotentialStatus.MAJOR_CONSTRAINT_IDENTIFIED);
    expect(byType(r, "adu").summary).toMatch(/supports 1 dwelling unit by the density formula/);
  });
  it("a small lot that only qualifies under the conditional small-lot allowance needs verification: neither a candidate nor a failure", () => {
    const r = assessPropertyPotential(base({ lotAreaSqFt: 1900, existing: { ...EXISTING, mappedFootprintSqFt: 400 } }));
    const adu = byType(r, "adu");
    expect(adu.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/up to 4 units, which requires that it contain no riparian corridor, wetland or wetland buffer, submerged land or shoreline setback area, or steep-slope area where development is not allowed/);
    expect(r.verificationItems.some((v) => /small-lot or mid-lot unit allowance/.test(v))).toBe(true);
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
  it("no lot area: whatever rests on it needs verification, never a fabricated 0 or a failure", () => {
    const r = assessPropertyPotential(base({ lotAreaSqFt: undefined }));
    for (const t of ["adu", "garage", "shed", "deck"]) expect(byType(r, t).status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    expect(byType(r, "adu").unresolved.map((f) => f.text).join(" ")).toMatch(/lot area could not be computed/);
    expect(r.overview.lotAreaSqFt).toBeUndefined();
    expect(byType(r, "fence").status).toBe(PotentialStatus.STRONG_CANDIDATE); // nothing about a fence rests on the lot area
    expect(r.statusCounts.MAJOR_CONSTRAINT_IDENTIFIED).toBe(0);
  });
  it("no building outlines: coverage and floor area are unresolved with the reason, the rest still assessed", () => {
    const r = assessPropertyPotential(base({ existing: undefined, existingUnavailableReason: "Seattle's building outlines could not be retrieved for this parcel" }));
    expect(r.overview.existing).toEqual({ available: false, unavailableReason: "Seattle's building outlines could not be retrieved for this parcel" });
    const adu = byType(r, "adu");
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/building outlines could not be retrieved.*room left could not be checked/);
    for (const t of ["adu", "garage", "shed", "deck"]) expect(byType(r, t).status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    expect(r.verificationItems.some((v) => /Confirm the existing buildings/.test(v))).toBe(true);
  });
  it("no critical-area data: it is stated as unknown (never 'none mapped'), is a top verification item, and a clean map is stated as advisory only", () => {
    const r = assessPropertyPotential(base({ ecaFindings: undefined }));
    expect(r.propertyConstraints).toEqual([]);
    for (const o of r.opportunities) expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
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

describe("a lookup that did not answer is never read as a clean result", () => {
  const unanswered = (hazardType: string): CriticalAreaFinding => ({ ...eca(hazardType, "INDETERMINATE") });
  const answered = (hazardType: string): CriticalAreaFinding => ({ ...eca(hazardType, "NO_INTERSECTION"), individualLayerResult: false });
  const overviewValue = (r: ReturnType<typeof assessPropertyPotential>, label: string) => buildPropertyPotentialView(r).overview.find((o) => o.label === label)?.value;

  it("some critical-area layers unanswered: never 'none mapped'; each is named, nothing is affirmative, and it leads what to investigate", () => {
    const r = assessPropertyPotential(base({ ecaFindings: [unanswered("liquefaction_prone"), answered("flood_prone")] }));
    expect(overviewValue(r, "Mapped critical areas")).toBe("None mapped among those that could be determined; could not determine: liquefaction-prone (confirm with SDCI)");
    expect(r.propertyConstraints[0]!.text).toMatch(/liquefaction-prone map did not answer/);
    for (const o of r.opportunities) expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    expect(r.verificationItems[0]).toMatch(/mapped area for liquefaction-prone/);
    expect(buildPropertyPotentialView(r).headline[1]!.text).not.toMatch(/property-wide constraint/);
  });
  it("every layer unanswered: the overview says it could not be determined", () => {
    const r = assessPropertyPotential(base({ ecaFindings: [unanswered("steep_slope"), unanswered("wetland")] }));
    expect(overviewValue(r, "Mapped critical areas")).toBe("Could not be determined for this report (confirm with SDCI)");
  });
  it("landmark lookup unanswered: stated, nothing is affirmative, and it is a top item to investigate", () => {
    const r = assessPropertyPotential(base({ landmarkChecked: false }));
    expect(overviewValue(r, "Landmark status")).toMatch(/Could not be retrieved/);
    for (const o of r.opportunities) expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    expect(r.verificationItems[0]).toMatch(/designated landmark/);
    expect(r.coverageLimitations.some((l) => /designated landmark could not be retrieved/.test(l))).toBe(true);
    expect(overviewValue(assessPropertyPotential(base()), "Landmark status")).toBeUndefined();
  });
});

describe("what the maps do not show is not assumed", () => {
  it("no building mapped: nothing that is added to a main building is a candidate; a fence is unaffected", () => {
    const r = assessPropertyPotential(base({ existing: { buildingCount: 0, mappedFootprintSqFt: 0, caveat: "x" } }));
    for (const t of ["adu", "garage", "shed", "deck"]) {
      expect(byType(r, t).status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
      expect(byType(r, t).unresolved.some((f) => /No building is mapped/.test(f.text))).toBe(true);
    }
    expect(byType(r, "fence").status).toBe(PotentialStatus.STRONG_CANDIDATE);
    expect(r.verificationItems[0]).toMatch(/no building is mapped/);
    expect(buildPropertyPotentialView(r).overview.find((o) => o.label === "Existing buildings")?.value).toMatch(/^None mapped/);
  });
  it("buildings covering most of the lot: no structure is a strong candidate, even in a zone with no coverage limit", () => {
    const r = assessPropertyPotential(base({ zoning: singleZoneContext("MR (M)"), lotAreaSqFt: 10_228, existing: { ...EXISTING, mappedFootprintSqFt: 10_172 } }));
    for (const t of ["adu", "garage", "shed", "deck"]) {
      expect(byType(r, t).status).toBe(PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
      expect(byType(r, t).constraints.map((f) => f.text).join(" ")).toMatch(/cover about 99% of the lot, so there may be little open ground/);
    }
    expect(byType(r, "fence").status).toBe(PotentialStatus.STRONG_CANDIDATE);
  });
  it("an ADU answer says the existing units are not checked, and an overlay answer says its rules are not checked", () => {
    expect(byType(assessPropertyPotential(base()), "adu").summary).toMatch(/How many dwelling units and ADUs the property has now is not checked/);
    const r = assessPropertyPotential(base({ zoning: singleZoneContext("NR", { overlays: { shorelineDistrict: true } }) }));
    for (const o of r.opportunities) expect(o.summary).toMatch(/Rules tied to a shoreline district are not checked/);
  });
  it("a report never carries purchase-gate wording", () => {
    expect(JSON.stringify(assessPropertyPotential(base({ zoning: unavailableZoneContext() })))).not.toMatch(/Nothing was charged/i);
  });
  it("a clean property carries no critical-area line at all", () => {
    expect(JSON.stringify(assessPropertyPotential(base()).opportunities)).not.toMatch(/appears under every project/);
  });
  it("a known slide, which may be only a point, is not called an area", () => {
    const r = assessPropertyPotential(base({ ecaFindings: [eca("known_slides", "INTERSECTS")] }));
    expect(r.propertyConstraints[0]!.text).toMatch(/^A mapped known slide \(an affected area, starting point or scarp\) is on this property/);
  });
  it("hazards are named in plain words", () => {
    const r = assessPropertyPotential(base({ ecaFindings: [eca("potential_slide_areas", "INTERSECTS")] }));
    expect(r.propertyConstraints[0]!.text).toMatch(/^Mapped potential slide area intersects/);
  });
});

describe("coverage limits are never read as 'yes' (or as 'no')", () => {
  it("a zone Permit Preflight does not cover: not yet supported, with the statement that it says nothing about possibility", () => {
    const r = assessPropertyPotential(base({ zoning: singleZoneContext("SM-UP 85"), rulesByProject: NO_RULES }));
    for (const o of r.opportunities) {
      expect(o.status).toBe(PotentialStatus.NOT_YET_SUPPORTED);
      expect(o.summary).toMatch(/says nothing about whether it is possible/);
      expect(o.drillDown.available).toBe(false);
    }
    expect(r.coverageLimitations.filter((l) => /does not yet cover/.test(l))).toHaveLength(5);
    expect(r.ruleVersionsUsed).toEqual([]);
  });
  it("industrial-buffer ADUs are not applicable (source-verified); the rest are assessed as the zone allows", () => {
    const r = assessPropertyPotential(base({ zoning: singleZoneContext("IB U/45"), rulesByProject: NO_RULES }));
    expect(byType(r, "adu").status).toBe(PotentialStatus.NOT_APPLICABLE);
    expect(byType(r, "garage").status).toBe(PotentialStatus.NOT_YET_SUPPORTED);
  });
  it("a split zone states ONE unresolved fact for the differing standards, not one line per standard", () => {
    const r = assessPropertyPotential(base({ zoning: splitZoneContext([["NR", 0.6], ["LR1 (M)", 0.4]]) }));
    const adu = byType(r, "adu");
    expect(adu.status).toBe(PotentialStatus.REQUIRES_VERIFICATION); // the standards the zones answer differently are not checked at all
    expect(adu.summary).toMatch(/which zone's standards apply where you would build/);
    expect(adu.unresolved.filter((f) => /more than one zone/.test(f.text))).toHaveLength(1);
    expect(r.propertyConstraints.map((f) => f.text).join(" ")).toMatch(/more than one zone \(NR, 60%; LR1 \(M\), 40%\)/);
    expect(r.overview.zoning.designations.map((d) => d.label)).toEqual(["NR", "LR1 (M)"]);
  });
  it("Lowrise: no lot-coverage percentage and no density-by-area limit are stated as such; FAR is arithmetic on the rule's figure", () => {
    const r = assessPropertyPotential(base({ zoning: singleZoneContext("LR1 (M)"), lotAreaSqFt: 5000 }));
    const adu = byType(r, "adu");
    expect(adu.limits.find((l) => l.label === "Number of ADUs")?.value).toMatch(/no limit on the number of dwelling units by lot area/);
    expect(adu.limits.map((l) => l.label)).toContain("Lot coverage");
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/1\.3 times the lot, about 6,500 sq ft/);
  });
});

describe("limit sentences say what the active rules say", () => {
  const report = (zone: string) => assessPropertyPotential(base({ zoning: singleZoneContext(zone), lotAreaSqFt: 6000 }));
  const limit = (zone: string, type: string, label: string) => byType(report(zone), type).limits.find((l) => l.label === label);

  it("setbacks carry averages, alley and unit-count variations", () => {
    expect(limit("NR", "adu", "ADU setbacks")?.value).toBe("front 15 ft (10 ft with three or more dwelling units); rear 5 ft (none on an alley); side 5 ft average, 3 ft minimum (3 ft on a lot under 5,000 sq ft in a frequent transit service area)");
    expect(limit("LR1 (M)", "adu", "ADU setbacks")?.value).toMatch(/front 7 ft average, 5 ft minimum; rear 7 ft average, 5 ft minimum \(none on an alley\); side 5 ft/);
    expect(limit("MR (M)", "adu", "ADU setbacks")?.value).toMatch(/side 7 ft average, 5 ft minimum \(for structures up to 42 ft\)/);
    expect(limit("NC2-55 (M)", "adu", "ADU setbacks")?.value).toMatch(/across an alley/);
    expect(limit("LR1 (M)", "shed", "Accessory structure setbacks")?.value).toMatch(/Not in the front setback \(7 ft average, 5 ft minimum\); at least 7 ft from a street lot line/);
  });
  it("a shed's separation from the house is not shortened to its smallest figure", () => {
    expect(limit("NR", "shed", "Separation from the house")?.value).toBe("3 ft (eave to eave) for a shed in the rear setback; 5 ft between structures containing floor area elsewhere");
  });
  it("fence heights: the open-top allowance only where the rule gives one, and the permit exemption keeps its masonry condition", () => {
    expect(limit("NR", "fence", "Fence height (side and rear setbacks)")?.value).toMatch(/^6 ft; up to 8 ft with a predominantly open feature on top/);
    expect(limit("NR", "fence", "Fence height (front and street-side setbacks)")?.value).toBe("4 ft; the tallest part, including on a slope, may not exceed 6 ft");
    expect(limit("NC2-55 (M)", "fence", "Fence height (side and rear setbacks)")?.value).not.toMatch(/open feature/);
    expect(limit("NR", "fence", "Building permit")?.value).toMatch(/no masonry or concrete element above 6 ft.*Zoning rules still apply/);
    const withoutMasonry = assessPropertyPotential(base({ rulesByProject: { ...REAL, fence: REAL.fence.filter((x) => typeOf(x) !== "FENCE_F6_PERMIT_MASONRY_CONCRETE") } }));
    expect(byType(withoutMasonry, "fence").limits.some((l) => l.label === "Building permit")).toBe(false);
  });
  it("deck allowances are hedged, and the permit exemption keeps its conditions", () => {
    for (const zone of ["NR", "LR1 (M)", "MR (M)", "NC2-55 (M)"]) {
      expect(limit(zone, "deck", "Deck in a required setback")?.value).toMatch(/Up to 18 in above grade is allowed\..*SDCI decides whether a further allowance applies/);
      expect(limit(zone, "deck", "Building permit")?.value).toMatch(/not over a basement or story below.*permit in an environmentally critical area.*Zoning rules still apply/);
    }
    expect(limit("NR", "deck", "Deck and lot coverage")?.value).toMatch(/no more than 36 in above grade is not counted/);
  });
  it("a floor-area figure that is only the minimum is never presented as the limit", () => {
    expect(limit("NC2-55 (M)", "adu", "Floor area ratio")?.value).toMatch(/^Never less than 2\.5 times the lot; higher where the mapped height limit is higher/);
    const unresolved = byType(report("NC2-55 (M)"), "adu").unresolved.map((f) => f.text).join(" ");
    expect(unresolved).toMatch(/at least 2\.5 times the lot \(at least 15,000 sq ft/);
    expect(byType(report("NC2-55 (M)"), "adu").constraints.some((f) => /Floor area may be limited/.test(f.text))).toBe(false);
  });
});

describe("citations are the rule rows' own", () => {
  const ZONES = ["NR", "LR1 (M)", "LR3 (M)", "MR (M)", "HR (M)", "NC2-55 (M)", "C1-65 (M)", "C2-65 (M)"];
  const known = [...new Set(SNAPSHOT.flatMap((r) => r.citation.smcSections.map((x) => citationOf({ citation: { smcSections: [x] } } as RegulatoryRule)!)))].sort((a, b) => b.length - a.length);

  it("every cited section on every limit and rule-backed fact exists on an ACTIVE rule row, and includes the cited row's own", () => {
    expect(known.length).toBeGreaterThan(0);
    const byId = new Map(SNAPSHOT.map((r) => [r.id, r]));
    let checked = 0;
    for (const zone of ZONES) {
      const r = assessPropertyPotential(base({ zoning: singleZoneContext(zone), lotAreaSqFt: 6000 }));
      for (const o of r.opportunities) {
        for (const item of [...o.limits, ...o.favorable, ...o.constraints, ...o.unresolved]) {
          if (!item.citation) continue;
          const residue = known.reduce((text, section) => text.split(section).join(""), item.citation);
          expect(residue.replace(/[, ]/g, ""), `${zone} ${o.type}: ${item.citation}`).toBe("");
          const own = item.ruleId ? citationOf(byId.get(item.ruleId)) : undefined;
          expect(own, `${zone} ${o.type}: a cited item names its rule row`).toBeDefined();
          for (const section of byId.get(item.ruleId!)!.citation.smcSections) expect(item.citation).toContain(section);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
  it("the residential code and SDCI pages are not relabelled as the Municipal Code, and nothing says 'SMC SMC'", () => {
    for (const zone of ZONES) {
      const text = JSON.stringify(assessPropertyPotential(base({ zoning: singleZoneContext(zone) })));
      expect(text).not.toMatch(/SMC SMC|SMC 20\d\d |SMC SDCI/);
    }
  });
});

describe("a rule row with an unexpected spec never breaks the report", () => {
  it("contributes no limit and no error, and the answer is no longer affirmative without it", () => {
    const rules = REAL.adu.map((x) => (typeOf(x) === "ADU_A5_HEIGHT" ? ({ ...x, ruleSpecification: { ruleType: "ADU_A5_HEIGHT", maxFt: "tall" } } as unknown as RegulatoryRule) : x));
    const r = assessPropertyPotential(base({ rulesByProject: { ...REAL, adu: rules } }));
    expect(byType(r, "adu").limits.some((l) => l.label === "ADU height limit")).toBe(false);
    expect(byType(r, "adu").status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    expect(byType(r, "adu").unresolved.map((f) => f.text).join(" ")).toMatch(/could not be read for this report/);
  });
});

describe("the county's recorded use", () => {
  it("a home is stated in the overview in plain words", () => {
    const view = buildPropertyPotentialView(assessPropertyPotential(base()));
    expect(view.overview).toContainEqual({ label: "Use (King County record)", value: "Single-family home" });
  });
  it("a condominium: nothing is affirmative, not even a fence, and the owners' association is named", () => {
    const r = assessPropertyPotential(base({ presentUse: { kind: "CONDOMINIUM", label: "Condominium(Residential)" } }));
    for (const o of r.opportunities) {
      expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
      expect(o.unresolved.map((f) => f.text).join(" ")).toMatch(/condominium/);
    }
  });
  it("a business or an unrecorded use: nothing added to a home is affirmative; a fence is unaffected", () => {
    for (const presentUse of [{ kind: "OTHER", label: "Medical/Dental Office" }, { kind: "UNRECORDED" }] as const) {
      const r = assessPropertyPotential(base({ presentUse }));
      for (const type of ["adu", "garage", "shed", "deck"]) expect(byType(r, type).status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
      expect(byType(r, "fence").status).toBe(PotentialStatus.STRONG_CANDIDATE);
    }
  });
});

describe("zone designations", () => {
  it("two map polygons of the same zone are one zone, not a split lot", () => {
    const r = assessPropertyPotential(base({ zoning: splitZoneContext([["NR", 0.53], ["NR", 0.47]]) }));
    expect(r.overview.zoning.designations).toEqual([{ label: "NR", share: 1, familyName: "Neighborhood Residential" }]);
    expect(JSON.stringify(r)).not.toMatch(/more than one zone/);
    expect(byType(r, "adu").status).toBe(PotentialStatus.STRONG_CANDIDATE);
  });
});

describe("a floor area ratio of one", () => {
  it("reads as the lot area, never '1 times the lot'", () => {
    for (const lotAreaSqFt of [3000, 4283, 6000, 20000]) {
      expect(JSON.stringify(assessPropertyPotential(base({ lotAreaSqFt })))).not.toMatch(/(?<![\d.])1 times\b/);
    }
  });
});

describe("an affirmative answer never implies room on the lot", () => {
  it("the status label and the headline say what was and was not checked", () => {
    const view = buildPropertyPotentialView(assessPropertyPotential(base()));
    expect(view.lead!.statusLabel).toBe("No lot-level obstacle found");
    expect(view.headline[0]!.text).toMatch(/whether it fits there, was not checked/);
    expect(JSON.stringify(view)).not.toMatch(/Strong candidate/i);
  });
});

describe("Neighborhood Residential floor area covers every structure", () => {
  it("a garage and a shed say the lot's floor area limit applies to them and was not checked, citing the rule row; a deck and a fence do not", () => {
    const r = assessPropertyPotential(base());
    for (const type of ["garage", "shed"]) {
      const o = byType(r, type);
      const fact = o.unresolved.find((f) => /floor area limit applies to all structures/.test(f.text))!;
      expect(fact.citation).toMatch(/23\.44\.050/);
      expect(r.ruleVersionsUsed).toContain(fact.ruleId);
      expect(o.summary).toMatch(/existing floor area, which also limits it, is not known/);
    }
    for (const type of ["deck", "fence"]) expect(JSON.stringify(byType(r, type))).not.toMatch(/floor area/i);
  });
});

describe("the ADU's favorable line says what its cited rows say", () => {
  it.each(["NR", "LR1 (M)", "MR (M)", "NC2-55 (M)"])("%s: the number allowed per lot, with the count rows' citation", (zone) => {
    const adu = byType(assessPropertyPotential(base({ zoning: singleZoneContext(zone) })), "adu");
    expect(adu.favorable[0]!.text).toMatch(/Up to 2 ADUs per lot are allowed/);
    expect(adu.favorable[0]!.citation).toMatch(/23\.42\.022\.C/);
  });
});

// Regression tests for the findings of independent review decision db55d995 (2026-12-08).
describe("review finding: critical-area maps that were not retrieved", () => {
  const r = assessPropertyPotential(base({ ecaFindings: undefined }));
  it("no density or coverage-room figure is presented as favorable", () => {
    for (const o of r.opportunities) expect(o.favorable.map((f) => f.text).join(" ")).not.toMatch(/dwelling units in total|sq ft of room/);
    expect(byType(r, "adu").unresolved.map((f) => f.text).join(" ")).toMatch(/dwelling units in total.*may include land that is not counted/s);
  });
});

describe("review finding: a deck has no coverage limit of its own", () => {
  it.each([[3000, 1700], [3000, 2400], [6000, 1500]])("lot %d, mapped %d: no percentage limit or room is stated under the deck", (lotAreaSqFt, mappedFootprintSqFt) => {
    const deck = byType(assessPropertyPotential(base({ lotAreaSqFt, existing: { ...EXISTING, mappedFootprintSqFt } })), "deck");
    expect(JSON.stringify([deck.favorable, deck.constraints, deck.unresolved, deck.summary])).not.toMatch(/50%|60%|sq ft of room/);
    expect(deck.unresolved.map((f) => f.text).join(" ")).toMatch(/not checked against the lot's coverage limit/);
  });
});

describe("review finding: nothing assessed is not 'no obstacle'", () => {
  it("an unsupported zone's headline says nothing here tells whether there is an obstacle", () => {
    const view = buildPropertyPotentialView(assessPropertyPotential(base({ zoning: singleZoneContext("SM-UP 85"), rulesByProject: NO_RULES })));
    expect(view.headline[1]!.text).toMatch(/nothing here says whether there is an obstacle/);
    expect(view.headline[1]!.text).not.toMatch(/No major/);
  });
});

describe("review finding: every rule row a sentence rests on is recorded", () => {
  const idsOf = (type: CoreProjectType, ...types: string[]) => REAL[type].filter((x) => types.includes(typeOf(x)) && (x as unknown as { applicableZone: string }).applicableZone === "NR").map((x) => x.id);
  it("the deck and fence permit sentences record their condition and disclaimer rows", () => {
    const r = assessPropertyPotential(base());
    const wanted = [
      ...idsOf("deck", "DECK_D3_PERMIT_EXEMPTION", "DECK_D5_ECA_CONDITION", "DECK_D6_EXEMPTION_NOT_ZONING_COMPLIANCE"),
      ...idsOf("fence", "FENCE_F5_PERMIT_HEIGHT_EXEMPTION", "FENCE_F6_PERMIT_MASONRY_CONCRETE", "FENCE_F7_EXEMPTION_NOT_ZONING_COMPLIANCE", "FENCE_F8_PERMIT_FLOOD_PRONE_CONDITION"),
    ];
    expect(wanted).toHaveLength(7);
    for (const id of wanted) expect(r.ruleVersionsUsed).toContain(id);
  });
  it("every real rule row that speaks for an opportunity can be read (so the unreadable path is never triggered by today's rules)", () => {
    for (const zone of ["NR", "LR1 (M)", "LR3 (M)", "MR (M)", "HR (M)", "NC2-55 (M)", "C1-65 (M)"]) {
      expect(JSON.stringify(assessPropertyPotential(base({ zoning: singleZoneContext(zone) })))).not.toMatch(/could not be read for this report/);
    }
  });
});

describe("founder decision: 'Constraints found' (2026-12-10)", () => {
  const constrained = assessPropertyPotential(base({ ecaFindings: [{ ...eca("liquefaction_prone", "INTERSECTS"), individualLayerResult: true }] }));
  const view = buildPropertyPotentialView(constrained);
  it("the status reads as a finding, not as feasibility, and the internal code is unchanged", () => {
    expect(constrained.opportunities.every((o) => o.status === PotentialStatus.POSSIBLE_WITH_CONSTRAINTS)).toBe(true);
    for (const o of [view.lead!, ...view.others]) {
      expect(o.statusLabel).toBe("Constraints found");
      expect(o.summary).toMatch(/^Property-level constraints were found for/);
    }
    expect(JSON.stringify(view)).not.toMatch(/looks possible|Possible, with constraints|looks promising here/i);
  });
  it("projects with constraints are listed under what looks difficult, not under what looks promising", () => {
    expect(view.headline[0]!.text).toBe("Nothing could be assessed as clear of obstacles at the property level yet.");
    expect(view.headline[1]!.text).toMatch(/Constraints found for: ADU, detached garage, shed or accessory structure, deck and fence/);
  });
  it("a clean lot still lists only the clear projects as promising", () => {
    const clean = buildPropertyPotentialView(assessPropertyPotential(base()));
    expect(clean.headline[0]!.text).toMatch(/^No lot-level obstacle found for:/);
    expect(clean.headline[1]!.text).not.toMatch(/Constraints found for/);
  });
});
