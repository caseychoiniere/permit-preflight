/**
 * Critical-Area source-precedence policy - BR-5, BR-5a (business-rules.md). Formalizes Unit 0B
 * Track 4's validated findings. Produces a CriticalAreaFinding - a spatial/map FACT ONLY, never
 * a regulatory conclusion (that derivation is BR-4a, owned exclusively by the Regulatory Rules
 * Engine - see src/regulatory-rules-engine/eca-implication.ts).
 */

import { AdvisoryStatus, MappedIntersectionResult } from "./types.js";
import type { CriticalAreaFinding, QueriedLayers } from "./types.js";

/** SDCI names exactly these two hazard types as map-dispositive; every other hazard type is
 * advisory-only, per Unit 0B Track 4's verified finding. */
/** Every hazard a complete critical-area lookup answers for. A list that lacks one did not look it up. */
export const EXPECTED_HAZARD_TYPES: readonly string[] = ["steep_slope", "known_slides", "potential_slide_areas", "riparian_corridor", "wetland", "priority_habitat", "flood_prone", "landfill_historical", "liquefaction_prone", "peat_settlement"];

const MAP_DISPOSITIVE_HAZARD_TYPES = new Set(["priority_habitat", "peat_settlement"]);

export function advisoryStatusFor(hazardType: string): AdvisoryStatus {
  return MAP_DISPOSITIVE_HAZARD_TYPES.has(hazardType) ? AdvisoryStatus.MAP_DISPOSITIVE : AdvisoryStatus.ADVISORY_ONLY;
}

export interface LayerQueryResult {
  hazardType: string;
  /** undefined = layer was not queried/not available for this hazard type. */
  individualLayerResult?: boolean;
  combinedLayerResult?: boolean;
  /** Distance in feet from the query point to the individual layer's nearest polygon edge, if
   * computable - used for BR-5.3's proximity check. undefined when not computable. */
  distanceToIndividualLayerEdgeFt?: number;
  layerVintageNote?: string;
  /** Provenance: the services and layer ids actually queried, carried through to the persisted finding unchanged. */
  sourceLayers?: { individual: QueriedLayers; combined: QueriedLayers };
}

export interface ToleranceBasis {
  /** A human-readable description of where this tolerance comes from - BR-5a requires this be
   * source/layer-pair-specific, never a single universal constant. */
  basis: string;
  toleranceFt: number;
}

/**
 * BR-5a: source/layer-pair-specific tolerance. Unit 0B's ~15-20m (49-66ft) observation is
 * preserved here as the specific, documented value for the ONE relationship it was measured
 * against (combined layer vs. individual Steep Slope layer) - not applied to any other hazard
 * type without its own basis.
 */
export function toleranceFor(hazardType: string): ToleranceBasis | undefined {
  if (hazardType === "steep_slope") {
    return {
      basis:
        "Unit 0B Track 4 empirical observation: combined ECA layer is a dissolved/generalized union of the " +
        "individual Steep Slope layer, producing a measured ~15-20m (49-66ft) discrepancy band near polygon edges.",
      toleranceFt: 66,
    };
  }
  // No documented tolerance basis for other hazard types yet - callers must not assume one.
  return undefined;
}

/**
 * The hazard's own map did not answer. It is INDETERMINATE like a lot too close to a mapped edge to call, but it is a different thing to tell a customer:
 * nothing was read, so it is neither an indication that the hazard is there nor a clean result.
 */
export function isUnansweredHazard(finding: CriticalAreaFinding): boolean {
  return finding.mappedIntersectionResult === MappedIntersectionResult.INDETERMINATE && finding.sourceLayers?.individual.answered === false;
}

/** BR-5: map-fact-level precedence policy. */
export function resolveCriticalAreaFinding(query: LayerQueryResult): CriticalAreaFinding {
  const advisoryStatus = advisoryStatusFor(query.hazardType);
  const tolerance = toleranceFor(query.hazardType);

  const mappedIntersectionResult = decideMappedIntersection(query, tolerance);

  return {
    hazardType: query.hazardType,
    ...(query.sourceLayers ? { sourceLayers: query.sourceLayers } : {}),
    individualLayerResult: query.individualLayerResult,
    combinedLayerResult: query.combinedLayerResult,
    mappedIntersectionResult,
    advisoryStatus,
    toleranceBasis: tolerance?.basis ?? "no documented source/layer-pair tolerance basis for this hazard type",
    layerVintageNote: query.layerVintageNote,
  };
}

function decideMappedIntersection(query: LayerQueryResult, tolerance: ToleranceBasis | undefined): MappedIntersectionResult {
  // BR-5.1: individual authoritative layer always takes precedence; a combined-layer-only hit
  // never produces INTERSECTS.
  // Corrected 2026-10-08: an unavailable individual layer is always INDETERMINATE. The combined service is a generalized copy of the same data (Unit 0B
  // measured a 49-66 ft discrepancy for steep slope), so its "no" is not a trustworthy substitute for the authoritative layer's answer; it stays on the
  // finding as supporting evidence. (Before this, a combined "false" produced NO_INTERSECTION - a clean result for a hazard whose own layer never answered.)
  if (query.individualLayerResult === undefined) {
    return MappedIntersectionResult.INDETERMINATE;
  }

  // BR-5.3: proximity to the individual layer's edge, within the source-specific tolerance,
  // is treated as indeterminate rather than a confident answer.
  if (
    tolerance &&
    query.distanceToIndividualLayerEdgeFt !== undefined &&
    query.distanceToIndividualLayerEdgeFt <= tolerance.toleranceFt
  ) {
    return MappedIntersectionResult.INDETERMINATE;
  }

  return query.individualLayerResult ? MappedIntersectionResult.INTERSECTS : MappedIntersectionResult.NO_INTERSECTION;
}
