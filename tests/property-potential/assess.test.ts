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
const eca = (hazardType: string, mappedIntersectionResult: "INTERSECTS" | "NO_INTERSECTION" | "INDETERMINATE"): CriticalAreaFinding => ({ hazardType, mappedIntersectionResult, advisoryStatus: "ADVISORY_ONLY", toleranceBasis: "test" }) as CriticalAreaFinding;
/** What the real retriever returns for a lot with nothing mapped: one answered, clean result per hazard (never an empty list, which means nothing was read). */
const CLEAN_ECA = ["steep_slope", "known_slides", "potential_slide_areas", "riparian_corridor", "wetland", "priority_habitat", "flood_prone", "landfill_historical", "liquefaction_prone", "peat_settlement"].map((h) => ({ ...eca(h, "NO_INTERSECTION"), individualLayerResult: false, sourceLayers: { individual: { service: "s", layerIds: [0], answered: true }, combined: { service: "c", layerIds: [0], answered: true } } }) as CriticalAreaFinding);
/** A complete hazard lookup (every hazard answered, none mapped) with the given findings in place of the same hazards. */
const hz = (...over: CriticalAreaFinding[]): CriticalAreaFinding[] => [...CLEAN_ECA.filter((c) => !over.some((o) => o.hazardType === c.hazardType)), ...over];
const base = (over: Partial<PropertyPotentialInput> = {}): PropertyPotentialInput => ({ parcelId: "123", zoning: singleZoneContext("NR"), lotAreaSqFt: 6000, existing: EXISTING, ecaFindings: CLEAN_ECA, landmarkChecked: true, presentUse: { kind: "HOME", label: "Single Family(Res Use/Zone)" }, rulesByProject: REAL, ...over });
const byType = (r: ReturnType<typeof assessPropertyPotential>, t: string) => r.opportunities.find((o) => o.type === t)!;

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
    // 6000 / 1250 = 4.8; the .8 does not round up. It is the base count, stated beside the allowances for smaller lots, never as the lot's maximum.
    expect(favorable).toMatch(/base density formula gives 4 dwelling units in total.*if the whole lot counts/);
    expect(favorable).toMatch(/Allowances for smaller lots may allow more: a lot under 7,500 sq ft may qualify for up to 6 units under conditions Permit Preflight does not establish/);
    expect(favorable).not.toMatch(/supports up to/);
    expect(favorable).toMatch(/generally not exceed 50% of the lot \(3,000 sq ft here, if the whole lot counts.*about 1,500 sq ft \(25%\)\. Against that base reference the mapped outlines are about 1,500 sq ft under it; this is a rough map-based comparison, not surveyed coverage and not a measure of usable space/);
    expect(favorable).not.toMatch(/at least about/);
    // per unit 3000 -> band 0.8, stated as a scenario (house plus one ADU)
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/floor area ratio limit for one house and one ADU \(two dwelling units in total; with more units the figure is different\) is 0\.8 times the lot, about 4,800 sq ft/);
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/roof outlines alone are about 1,500 sq ft \(31% of the figure above\); roof area is not chargeable floor area/);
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
    const r = assessPropertyPotential(base({ ecaFindings: hz(eca("liquefaction", "INTERSECTS"), eca("wetland", "NO_INTERSECTION")) }));
    expect(r.propertyConstraints).toHaveLength(1);
    expect(r.propertyConstraints[0]!.text).toMatch(/liquefaction area intersects this property/);
    expect(r.overview.mappedConstraints).toHaveLength(1);
    for (const o of r.opportunities) {
      expect(o.status).toBe(PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
      // The same line under every project names what is mapped and leaves the effect to be checked (a mapped hazard is a reason to check, not a proven effect on each project).
      expect(o.constraints.map((f) => f.text).join(" ")).toMatch(/Seattle's critical-area maps mark this property for liquefaction \(see Property constraints\)\. Whether and how that affects this project needs checking with SDCI/);
    }
    expect(buildPropertyPotentialView(r).headline[1]!.text).toMatch(/mark this property for liquefaction\. A mapped area intersects the property \(how much of it is not stated here\); whether and how it affects each project below needs checking with SDCI/);
    expect(JSON.stringify(r)).not.toMatch(/affects every project/);
    expect(r.verificationItems[0]).toMatch(/Ask SDCI how the mapped critical area/);
  });
  it("a mapped critical area of a kind left out of the counted lot area: density and coverage room are not presented as favorable", () => {
    const r = assessPropertyPotential(base({ ecaFindings: hz(eca("steep_slope", "INTERSECTS")) }));
    for (const t of ["adu", "garage", "shed"]) {
      const o = byType(r, t);
      expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
      expect(o.summary).toMatch(/how much of the lot area counts once critical areas are taken out/);
      expect(o.favorable.some((f) => /sq ft of room|dwelling units in total/.test(f.text))).toBe(false);
      expect(o.unresolved.some((f) => /How much of the lot counts was not established/.test(f.text))).toBe(true);
    }
    expect(byType(r, "fence").status).toBe(PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
  });
  it("an indeterminate mapping is unresolved, not a mapped constraint, and rules out an affirmative status", () => {
    const r = assessPropertyPotential(base({ ecaFindings: hz({ ...eca("liquefaction", "INDETERMINATE"), individualLayerResult: true }) })); // answered, but at the edge
    expect(r.overview.mappedConstraints).toHaveLength(0);
    expect(r.propertyConstraints[0]!.text).toMatch(/could not confidently place/);
    expect(byType(r, "adu").unresolved.some((f) => /indeterminate/.test(f.text))).toBe(true);
    for (const o of r.opportunities) expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
  });
  it("mapped coverage over 50%: stated as appearing over, never a definite obstacle; an ADU may still be possible without adding coverage", () => {
    const r = assessPropertyPotential(base({ lotAreaSqFt: 3000, existing: { ...EXISTING, mappedFootprintSqFt: 1700 } }));
    const adu = byType(r, "adu");
    expect(adu.status).toBe(PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
    // Not "adds no lot coverage": an unchanged footprint is not proof of how the code treats a conversion, which has its own provisions to confirm.
    expect(adu.summary).toMatch(/inside the existing house adds no new footprint, and converting an existing accessory structure has its own provisions/);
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
    const clean = assessPropertyPotential(base({ ecaFindings: CLEAN_ECA }));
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
    const r = assessPropertyPotential(base({ ecaFindings: hz(unanswered("liquefaction_prone"), answered("flood_prone")) }));
    expect(overviewValue(r, "Mapped critical areas")).toBe("None mapped among those that could be determined; could not determine: liquefaction-prone (confirm with SDCI)");
    expect(r.propertyConstraints[0]!.text).toMatch(/liquefaction-prone map did not answer/);
    for (const o of r.opportunities) expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    expect(r.verificationItems[0]).toMatch(/mapped area for liquefaction-prone/);
    expect(buildPropertyPotentialView(r).headline[1]!.text).not.toMatch(/property-wide constraint/);
  });
  it("every layer unanswered: the overview says it could not be determined", () => {
    const r = assessPropertyPotential(base({ ecaFindings: CLEAN_ECA.map((c) => unanswered(c.hazardType)) }));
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
      expect(byType(r, t).constraints.map((f) => f.text).join(" ")).toMatch(/cover about 99% of the lot, which is a prompt to confirm how much open ground there is/);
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
    const r = assessPropertyPotential(base({ ecaFindings: hz(eca("known_slides", "INTERSECTS")) }));
    expect(r.propertyConstraints[0]!.text).toMatch(/^A mapped known slide \(an affected area, starting point or scarp\) is on this property/);
  });
  it("hazards are named in plain words", () => {
    const r = assessPropertyPotential(base({ ecaFindings: hz(eca("potential_slide_areas", "INTERSECTS")) }));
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
    for (const zone of ["NR", "LR1 (M)", "MR (M)"]) {
      expect(limit(zone, "deck", "Deck in a required setback")?.value).toMatch(/Up to 18 in above grade is allowed\..*SDCI decides whether a further allowance applies/);
    }
    // The commercial row carries its own conditions; a blanket "up to 18 in is allowed" would drop them (review finding).
    const commercial = limit("NC2-55 (M)", "deck", "Deck in a required setback")?.value ?? "";
    expect(commercial).toMatch(/not within 5 ft of a lot in a residential zone, except decks accessory to residential uses that are no more than 18 inches above grade/);
    expect(commercial).not.toMatch(/^Up to 18 in above grade is allowed/);
    for (const zone of ["NR", "LR1 (M)", "MR (M)", "NC2-55 (M)"]) {
      expect(limit(zone, "deck", "Building permit")?.value).toMatch(/not over a basement or story below.*may need a permit even where it would otherwise be exempt.*Zoning rules still apply/);
    }
    expect(limit("NR", "deck", "Deck and lot coverage")?.value).toMatch(/or the part of a deck, no more than 36 in above existing grade is not counted/);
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
  const constrained = assessPropertyPotential(base({ ecaFindings: hz({ ...eca("liquefaction_prone", "INTERSECTS"), individualLayerResult: true }) }));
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

describe("review round 2: pass 1 findings (decision f23d8674)", () => {
  const texts = (r: ReturnType<typeof assessPropertyPotential>, type: string, key: "favorable" | "constraints" | "unresolved") => byType(r, type)[key].map((f) => f.text).join(" ");

  it("an empty hazard list means nothing was read, never 'nothing mapped'", () => {
    const r = assessPropertyPotential(base({ ecaFindings: [] }));
    expect(r.overview.mappedConstraintsChecked).toBe(false);
    for (const o of r.opportunities) expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
  });

  it("PP-01: the base density count is not a maximum, and allowances that could allow more are stated beside it", () => {
    const six = texts(assessPropertyPotential(base({ lotAreaSqFt: 6000 })), "adu", "favorable");
    expect(six).toMatch(/gives 4 dwelling units in total/);
    expect(six).toMatch(/up to 6 units under conditions Permit Preflight does not establish/);
    const small = texts(assessPropertyPotential(base({ lotAreaSqFt: 3000, existing: { ...EXISTING, mappedFootprintSqFt: 500 } })), "adu", "favorable");
    expect(small).toMatch(/gives 2 dwelling units/);
    expect(small).toMatch(/up to 4 units.*no riparian corridor.*up to 6 units/s);
  });

  it("PP-01: the floor-area figure is a stated scenario, reconciled with the small-lot figure and never 'the' limit", () => {
    const small = assessPropertyPotential(base({ lotAreaSqFt: 1500, existing: { ...EXISTING, mappedFootprintSqFt: 300 } }));
    const row = byType(small, "adu").limits.find((l) => /Floor area limit/.test(l.label))!;
    expect(row.label).toBe("Floor area limit (one house and one ADU)");
    expect(row.value).toMatch(/about 2,500 sq ft.*the greater of 2,400 sq ft and the 2,500 sq ft small-lot figure.*one house and one ADU \(two dwelling units in total; with more units the figure is different\)/);
    // A band table with an unreadable entry is unknown, never a shorter table.
    const broken = REAL.adu.map((x) => (typeOf(x) === "ADU_A7_FLOOR_AREA_RATIO" ? ({ ...x, ruleSpecification: { ...x.ruleSpecification, bands: [{ far: 0.6, overSqFtPerUnit: 4000 }, { far: "bad", overSqFtPerUnit: 2200 }, { far: 1, overSqFtPerUnit: 1600 }] } } as unknown as RegulatoryRule) : x));
    const r = assessPropertyPotential(base({ rulesByProject: { ...REAL, adu: broken } }));
    expect(byType(r, "adu").status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    expect(texts(r, "adu", "unresolved")).not.toMatch(/floor area ratio limit for one house/);
  });

  it("PP-01: stacked dwelling units' higher figure is stated beside the base figure where the row carries one", () => {
    const text = texts(assessPropertyPotential(base({ zoning: singleZoneContext("LR1 (M)"), lotAreaSqFt: 5000, existing: { ...EXISTING, mappedFootprintSqFt: 1000 } })), "garage", "unresolved");
    expect(text).toMatch(/for stacked dwelling units/);
  });

  it("PP-02: with the counted lot area unknown, no exceedance or room is stated, the limit is not read as fixed, and no headline is raised", () => {
    const r = assessPropertyPotential(base({ ecaFindings: undefined, lotAreaSqFt: 3000, existing: { ...EXISTING, mappedFootprintSqFt: 1700 } }));
    for (const t of ["adu", "garage", "shed"]) {
      expect(JSON.stringify(byType(r, t).constraints)).not.toMatch(/over that limit|appears to be over/);
      expect(texts(r, t, "unresolved")).toMatch(/How much of the lot counts was not established, so whether coverage is over the limit or what room is left was not determined/);
    }
    expect(r.difficulties).toEqual([]);
    expect(byType(r, "deck").summary).not.toMatch(/appear to cover a large part/);
  });

  it("PP-02: mapped outlines that add up to more than the lot are a disagreement, flagged and not clamped or compared with a limit", () => {
    const r = assessPropertyPotential(base({ lotAreaSqFt: 3000, existing: { ...EXISTING, mappedFootprintSqFt: 3300 } }));
    expect(JSON.stringify(r.opportunities)).not.toMatch(/about 100% of the lot/);
    expect(texts(r, "adu", "unresolved")).toMatch(/about 110% of the lot, more than the lot itself, so the building map and the parcel boundary disagree/);
    expect(r.verificationItems.join(" ")).toMatch(/add up to more than the lot/);
    for (const o of r.opportunities.filter((x) => x.type !== "fence")) expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
  });

  it("PP-02: the ADU coverage percentage is the row's own; a figure the report cannot compare with is unknown", () => {
    const rules = REAL.adu.map((x) => (typeOf(x) === "ADU_A6_LOT_COVERAGE" ? ({ ...x, ruleSpecification: { ...x.ruleSpecification, maxPercent: 45 } } as unknown as RegulatoryRule) : x));
    const r = assessPropertyPotential(base({ rulesByProject: { ...REAL, adu: rules } }));
    expect(byType(r, "adu").limits.find((l) => /Lot coverage/.test(l.label))!.value).toMatch(/45%/);
    expect(texts(r, "adu", "unresolved")).toMatch(/45%\) is not one this report can compare/);
    expect(byType(r, "adu").status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
  });

  it("PP-03: a malformed density allowance is unknown, never a definite obstacle", () => {
    const rules = REAL.adu.map((x) => (typeOf(x) === "ADU_A1_COUNT_AND_DENSITY" ? ({ ...x, ruleSpecification: { ruleType: "ADU_A1_COUNT_AND_DENSITY", maxAdusPerLot: 2, lotSqFtPerUnit: 1250, roundUpFractionOver: 0.85 } } as unknown as RegulatoryRule) : x));
    const r = assessPropertyPotential(base({ lotAreaSqFt: 1900, existing: { ...EXISTING, mappedFootprintSqFt: 400 }, rulesByProject: { ...REAL, adu: rules } }));
    expect(byType(r, "adu").status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    expect(byType(r, "adu").summary).not.toMatch(/supports 1 dwelling unit/);
  });

  it("PP-03: a deck or fence permit exemption is not stated without its condition rows; the standard is then reported unreadable", () => {
    for (const [type, drop] of [["deck", "DECK_D5_ECA_CONDITION"], ["deck", "DECK_D6_EXEMPTION_NOT_ZONING_COMPLIANCE"], ["fence", "FENCE_F8_PERMIT_FLOOD_PRONE_CONDITION"], ["fence", "FENCE_F7_EXEMPTION_NOT_ZONING_COMPLIANCE"], ["fence", "FENCE_F6_PERMIT_MASONRY_CONCRETE"]] as const) {
      const rules = REAL[type].filter((x) => typeOf(x) !== drop);
      const r = assessPropertyPotential(base({ rulesByProject: { ...REAL, [type]: rules } }));
      const o = byType(r, type);
      expect(o.limits.some((l) => l.label === "Building permit"), `${type} without ${drop}`).toBe(false);
      expect(o.unresolved.map((f) => f.text).join(" ")).toMatch(/could not be read for this report/);
      expect(o.status).toBe(PotentialStatus.REQUIRES_VERIFICATION);
    }
  });

  it("PP-03: a removed core standard (the ADU's height) makes the ADU not covered, never clear", () => {
    const rules = REAL.adu.filter((x) => typeOf(x) !== "ADU_A5_HEIGHT");
    const adu = byType(assessPropertyPotential(base({ rulesByProject: { ...REAL, adu: rules } })), "adu");
    expect([PotentialStatus.NOT_YET_SUPPORTED, PotentialStatus.REQUIRES_VERIFICATION]).toContain(adu.status);
  });

  it("PP-04: a zoning gap is in the overview, and all-verification reports never say 'no obstacle among what could be checked'", () => {
    const gap = { ...singleZoneContext("NR"), lotGap: "part of the parcel matched no zone in Seattle's zoning data" };
    const view = buildPropertyPotentialView(assessPropertyPotential(base({ zoning: gap })));
    expect(view.overview.find((o) => o.label === "Zoning")!.value).toMatch(/NR \(Neighborhood Residential\); part of the parcel matched no zone/);
    const none = buildPropertyPotentialView(assessPropertyPotential(base({ ecaFindings: undefined })));
    expect(none.headline[1]!.text).toBe("Not enough could be established at the property level to say whether there is an obstacle: every project below needs verification.");
  });

  it("PP-04: no accessory-use sentence is listed as favorable (it said nothing about the property)", () => {
    for (const o of assessPropertyPotential(base({ ecaFindings: undefined })).opportunities.filter((x) => x.type !== "adu")) expect(o.favorable).toEqual([]);
  });

  it("PP-05: the NR garage's 3 ft separation is the rear setback only; the ADU size row keeps its conditional cap, exclusions and existing-space relief; conversion has its own row", () => {
    const garage = byType(assessPropertyPotential(base()), "garage").limits.find((l) => l.label === "Garage separation from the house")!;
    expect(garage.value).toMatch(/3 ft \(eave to eave\) for a garage in the rear setback only/);
    const adu = byType(assessPropertyPotential(base()), "adu").limits;
    expect(adu.find((l) => l.label === "Maximum ADU size")!.value).toMatch(/35 sq ft of long-term bicycle parking is not counted.*existed before July 23, 2023 is not held to the limit and up to 250 sq ft of an attached garage is not counted \(whether that applies is not checked\)/);
    expect(adu.find((l) => l.label === "Converting an existing accessory structure")!.value).toMatch(/existed before July 23, 2023.*notwithstanding the lot-coverage, yard and setback provisions.*SMC 22\.206\.020 through SMC 22\.206\.140|22\.206\.020 through SMC 22\.206\.140/);
    const lr = byType(assessPropertyPotential(base({ zoning: singleZoneContext("LR1 (M)") })), "adu").limits.find((l) => l.label === "Maximum ADU size")!.value;
    expect(lr).toMatch(/frequent transit service area and has not been purchased for more than \$1,000 in the past 20 years/);
    expect(byType(assessPropertyPotential(base({ lotAreaSqFt: 3000, existing: { ...EXISTING, mappedFootprintSqFt: 1700 } })), "adu").summary).not.toMatch(/adds no lot coverage/);
  });

  it("PP-06: overlays and limited coverage lead to specific things to investigate", () => {
    const overlay = assessPropertyPotential(base({ zoning: singleZoneContext("NR", { overlays: { historicDistrict: true } }) }));
    expect(overlay.verificationItems.join(" ")).toMatch(/Ask SDCI which rules apply because the property is in a historic district/);
    const limited = assessPropertyPotential(base({ lotAreaSqFt: 3000, existing: { ...EXISTING, mappedFootprintSqFt: 1350 } }));
    expect(limited.verificationItems.join(" ")).toMatch(/Coverage looks limited by the mapped outlines/);
  });
});

describe("independent review round 3 (decision 7b7eff20): conclusions follow what was established", () => {
  const withSpec = (type: string, ruleType: string, patch: (spec: Record<string, unknown>) => void) => {
    const rules = (REAL as Record<string, RegulatoryRule[]>)[type]!.map((r) => {
      if (typeOf(r) !== ruleType) return r;
      const copy = structuredClone(r) as unknown as { ruleSpecification: Record<string, unknown> };
      patch(copy.ruleSpecification);
      return copy as unknown as RegulatoryRule;
    });
    return { ...REAL, [type]: rules } as Record<CoreProjectType, RegulatoryRule[]>;
  };

  it("a hazard list that lacks hazards (only flood answered) does not read as 'none mapped': the missing maps are undetermined", () => {
    const r = assessPropertyPotential(base({ ecaFindings: [CLEAN_ECA.find((c) => c.hazardType === "flood_prone")!] }));
    expect(r.overview.undeterminedHazards?.names).toHaveLength(9);
    expect(buildPropertyPotentialView(r).overview.find((o) => o.label === "Mapped critical areas")?.value).not.toMatch(/^None mapped \(the maps are advisory\)/);
  });

  it("when no project cleared verification, a historic district does not turn the headline into 'no major obstacle'", () => {
    const base0 = base({ ecaFindings: undefined, zoning: { ...singleZoneContext("NR"), overlays: { ...singleZoneContext("NR").overlays, historicDistrict: true } } });
    const text = buildPropertyPotentialView(assessPropertyPotential(base0)).headline[1]!.text!;
    expect(text).not.toMatch(/No major obstacle was found/);
    expect(text).toMatch(/every project below needs verification/);
  });

  it("the Lowrise and Midrise garage separation is not narrowed to the rear setback (only the Neighborhood Residential row says rear only)", () => {
    const nr = byType(assessPropertyPotential(base()), "garage").limits.find((l) => l.label === "Garage separation from the house")?.value ?? "";
    const lr = byType(assessPropertyPotential(base({ zoning: singleZoneContext("LR1 (M)") })), "garage").limits.find((l) => l.label === "Garage separation from the house")?.value ?? "";
    expect(nr).toMatch(/rear setback only/);
    expect(lr).toMatch(/standing in a required setback/);
    expect(lr).not.toMatch(/rear setback only/);
  });

  it("an unreadable ADU coverage percentage compares nothing (no 50% fallback)", () => {
    const r = assessPropertyPotential(base({ rulesByProject: withSpec("adu", "ADU_A6_LOT_COVERAGE", (s) => void (s["maxPercent"] = "unknown")) }));
    const adu = byType(r, "adu");
    expect(adu.unresolved.map((f) => f.text).join(" ")).toMatch(/lot-coverage percentage in the rule could not be read/);
    expect(adu.favorable.concat(adu.constraints).map((f) => f.text).join(" ")).not.toMatch(/Lot coverage may generally not exceed 50%/);
  });

  it("the floor-area figure says it uses the whole lot when the counted area was not established, and does not use outlines larger than the lot", () => {
    const unknown = assessPropertyPotential(base({ ecaFindings: undefined }));
    expect(byType(unknown, "adu").unresolved.map((f) => f.text).join(" ")).toMatch(/uses the whole lot; how much of the lot counts was not established/);
    const bigger = assessPropertyPotential(base({ lotAreaSqFt: 3000, existing: { ...EXISTING, mappedFootprintSqFt: 3300 } }));
    expect(byType(bigger, "adu").constraints.map((f) => f.text).join(" ")).not.toMatch(/Floor area may be limited/);
  });

  const without = (type: string, ruleType: string) => ({ ...REAL, [type]: (REAL as Record<string, RegulatoryRule[]>)[type]!.filter((r) => typeOf(r) !== ruleType) }) as Record<CoreProjectType, RegulatoryRule[]>;

  it("an expected Neighborhood Residential standard that is absent from the rules read is said, never silently dropped (floor area, lot coverage)", () => {
    const noFar = byType(assessPropertyPotential(base({ rulesByProject: without("adu", "ADU_A7_FLOOR_AREA_RATIO") })), "adu");
    expect(noFar.unresolved.map((f) => f.text).join(" ")).toMatch(/floor area limit for this zone could not be read/);
    expect(noFar.status).not.toBe(PotentialStatus.STRONG_CANDIDATE);
    const noCov = byType(assessPropertyPotential(base({ rulesByProject: without("adu", "ADU_A6_LOT_COVERAGE") })), "adu");
    expect(noCov.unresolved.map((f) => f.text).join(" ")).toMatch(/lot-coverage rule for this zone could not be read/);
    for (const [type, ruleType] of [["garage", "LOT_COVERAGE"], ["shed", "SHED_LOT_COVERAGE_C1A_BASE_MAXIMUM"]] as const) {
      expect(byType(assessPropertyPotential(base({ rulesByProject: without(type, ruleType) })), type).unresolved.map((f) => f.text).join(" ")).toMatch(/lot-coverage rule for this zone could not be read/);
    }
  });

  it("an ADU setback row whose side average is missing is not shown as a complete standard", () => {
    const r = assessPropertyPotential(base({ rulesByProject: withSpec("adu", "ADU_A3_SETBACKS", (s) => void delete s["sideAverageFt"]) }));
    expect(byType(r, "adu").limits.find((l) => l.label === "ADU setbacks")).toBeUndefined();
    expect(JSON.stringify(byType(r, "adu").unresolved)).toMatch(/could not be read|unreadable/i);
  });

  it("the report states that other standards (amenity area, tree protection, design standards) are not part of it", () => {
    expect(assessPropertyPotential(base()).coverageLimitations.join(" ")).toMatch(/amenity area, tree protection, design standards/);
  });
});
