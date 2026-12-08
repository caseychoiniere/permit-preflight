/**
 * A hazard map or landmark lookup that did not answer is its own state: never an indication that the condition is there, never a clean result, and always said.
 */
import { describe, expect, it } from "vitest";
import { unansweredSeattleEcaFindings } from "../../src/property-intelligence/seattle-eca.js";
import { isUnansweredHazard, resolveCriticalAreaFinding } from "../../src/spatial-analysis/eca.js";
import { deriveEcaRegulatoryImplication } from "../../src/regulatory-rules-engine/eca-implication.js";
import { evaluateEcaLotAreaAdjustment } from "../../src/regulatory-rules-engine/evaluate.js";
import { criticalAreaCard } from "../../src/report-generation-orchestrator/eca-display.js";
import { buildZoningContext } from "../../src/zoning/context.js";
import { LANDMARK_UNCHECKED_SUBJECT, zoningFindings } from "../../src/zoning/findings.js";
import { resolveApplicableRules } from "../../src/zoning/resolve.js";

const failed = unansweredSeattleEcaFindings();

describe("a hazard lookup that failed", () => {
  it("stands for every hazard as not answered, never as a clean or empty list", () => {
    expect(failed).toHaveLength(10);
    expect(failed.every(isUnansweredHazard)).toBe(true);
    expect(failed.some((f) => f.mappedIntersectionResult === "NO_INTERSECTION")).toBe(false);
  });

  it("an answered layer is not called unanswered, whatever it found", () => {
    for (const individualLayerResult of [true, false]) {
      const f = resolveCriticalAreaFinding({ hazardType: "wetland", individualLayerResult, sourceLayers: { individual: { service: "s", layerIds: [1], answered: true }, combined: { service: "c", layerIds: [1], answered: true } } });
      expect(isUnansweredHazard(f)).toBe(false);
    }
  });

  it("is said as not known, in the finding and on the report card", () => {
    const wetland = failed.find((f) => f.hazardType === "wetland")!;
    expect(deriveEcaRegulatoryImplication(wetland).reason).toMatch(/did not answer/);
    const card = criticalAreaCard(wetland as never);
    expect(card.badge).toBe("NOT CHECKED");
    expect(card.advisoryBadge).toBeUndefined();
    expect(card.text).toMatch(/did not answer/);
  });

  it("leaves the counted lot area unsettled without claiming any category is indicated", () => {
    const adjustment = evaluateEcaLotAreaAdjustment(failed);
    expect(adjustment.status).toBe("REQUIRES_VERIFICATION");
    if (adjustment.status === "REQUIRES_VERIFICATION") {
      expect(adjustment.mapIndicatedCategories).toEqual([]);
      expect(adjustment.unansweredCategories!.length).toBeGreaterThan(0);
    }
  });
});

describe("a landmark lookup that failed", () => {
  const lot = { zones: [{ zoning: "NR", baseZone: "NR", shorelineDistrict: false, historicDistrict: false, fractionOfParcel: 1 }], sampledPointCount: 1, coveredFraction: 1 };
  const subjects = (landmarkUnavailable: boolean) =>
    zoningFindings(resolveApplicableRules({ zoning: buildZoningContext({ lot, ...(landmarkUnavailable ? { landmarkUnavailable } : {}) }), candidateRules: [] }), { projectNoun: "shed", claimLabel: (t) => t }).map((f) => f.subject);

  it("is stated as something to verify", () => {
    expect(subjects(true)).toContain(LANDMARK_UNCHECKED_SUBJECT);
  });

  it("is not stated when the lookup answered", () => {
    expect(subjects(false)).not.toContain(LANDMARK_UNCHECKED_SUBJECT);
  });
});
