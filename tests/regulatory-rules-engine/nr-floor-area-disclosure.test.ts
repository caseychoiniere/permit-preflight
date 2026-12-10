/**
 * SMC 23.44.050.B applies the Neighborhood Residential floor area limit to every structure on the lot, a shed or detached garage included. No ACTIVE rule screens
 * it for those projects, so the screening must say so: in findings (which the web report, the PDF and the explanation all receive), never by silence.
 */
import { describe, expect, it } from "vitest";
import { evaluateProject, NR_FLOOR_AREA_SUBJECT, NR_GARAGE_PARKING_SUBJECT } from "../../src/regulatory-rules-engine/evaluate.js";
import { FindingClassification } from "../../src/regulatory-rules-engine/types.js";
import type { ProjectDetails } from "../../src/regulatory-rules-engine/types.js";
import { selectFindingsForExplanation } from "../../src/report-generation-orchestrator/pipeline.js";
import { singleZoneContext, splitZoneContext, unavailableZoneContext } from "../../src/zoning/context.js";
import type { ZoningContext } from "../../src/zoning/context.js";
import type { PropertyContext } from "../../src/property-intelligence/types.js";

const shed = { projectType: "shed", widthFt: 8, depthFt: 10, heightFt: 8, alleyAdjacent: false } as ProjectDetails;
const garage = { projectType: "garage", widthFt: 12, depthFt: 20, heightFt: 10, alleyAdjacent: false } as ProjectDetails;
const run = (project: ProjectDetails, zoningContext: ZoningContext) =>
  evaluateProject({ project, candidateActiveRules: [], candidateActiveInferencePolicies: [], propertyContext: { parcelId: "1", facts: [] } as unknown as PropertyContext, ecaFindings: [], zoningContext });
const floorArea = (project: ProjectDetails, zoning: ZoningContext) => run(project, zoning).findings.filter((f) => f.subject === NR_FLOOR_AREA_SUBJECT);

describe("Neighborhood Residential floor area disclosure", () => {
  it.each([["shed", shed], ["detached garage", garage]])("a %s screening states it once as something to verify, and the explanation receives it", (noun, project) => {
    const found = floorArea(project, singleZoneContext("NR"));
    expect(found).toHaveLength(1);
    expect(found[0]!.classification).toBe(FindingClassification.REQUIRES_VERIFICATION);
    expect(found[0]!.explanationBasis).toContain(`a new ${noun} may count toward the limit unless one of them applies`);
    expect(found[0]!.explanationBasis).toContain("SMC 23.44.050.B");
    expect(found[0]!.explanationBasis).toContain("does not check whether it does");
    expect(selectFindingsForExplanation(run(project, singleZoneContext("NR")).findings).map((f) => f.subject)).toContain(NR_FLOOR_AREA_SUBJECT);
  });

  it("states no floor area figure", () => {
    expect(floorArea(shed, singleZoneContext("NR"))[0]!.explanationBasis.replace("SMC 23.44.050.B", "")).not.toMatch(/\d/);
  });

  it("a lot split between Neighborhood Residential and another zone, with no footprint, still says it", () => {
    expect(floorArea(garage, splitZoneContext([["LR1 (M)", 0.6], ["NR", 0.4]]))).toHaveLength(1);
  });

  it("is not said where nothing of the lot is Neighborhood Residential (those zones screen their own floor area rules)", () => {
    expect(floorArea(shed, singleZoneContext("LR1 (M)"))).toHaveLength(0);
    expect(floorArea(shed, singleZoneContext("NC2-55 (M)"))).toHaveLength(0);
    // ...but a lot that is partly Neighborhood Residential says the lot-wide limit's bearing on a structure in another zone is not settled (review finding).
    const mixed = floorArea(shed, splitZoneContext([["LR1 (M)", 0.6], ["NR", 0.4]], { footprint: [["LR1 (M)", 1]] }));
    expect(mixed).toHaveLength(1);
    expect(mixed[0]!.explanationBasis).toMatch(/Part of this property is Neighborhood Residential.*would stand in another zone.*ask SDCI/);
  });

  it("when no zoning can be applied, the zoning notice already covers floor area, so it is not claimed to be Neighborhood Residential", () => {
    const out = run(shed, unavailableZoneContext());
    expect(out.findings.some((f) => f.subject === NR_FLOOR_AREA_SUBJECT)).toBe(false);
    expect(out.uncoveredConstraintTypes.join(" ")).toMatch(/floor area/);
  });
});

describe("Neighborhood Residential garage parking and access disclosure", () => {
  const parking = (project: ProjectDetails, zoning: ZoningContext) => run(project, zoning).findings.filter((f) => f.subject === NR_GARAGE_PARKING_SUBJECT);

  it("a garage screening states it once as something to verify, citing SMC 23.44.160, with no distance figure", () => {
    const [found] = parking(garage, singleZoneContext("NR"));
    expect(parking(garage, singleZoneContext("NR"))).toHaveLength(1);
    expect(found!.classification).toBe(FindingClassification.REQUIRES_VERIFICATION);
    expect(found!.explanationBasis).toContain("SMC 23.44.160");
    expect(found!.explanationBasis).toContain("does not check these rules");
    expect(found!.explanationBasis.replace("SMC 23.44.160", "")).not.toMatch(/\d/);
  });

  it("is not said for a shed, outside Neighborhood Residential, or when no zoning could be applied", () => {
    expect(parking(shed, singleZoneContext("NR"))).toHaveLength(0);
    expect(parking(garage, singleZoneContext("LR1 (M)"))).toHaveLength(0);
    expect(parking(garage, unavailableZoneContext())).toHaveLength(0);
  });
});
