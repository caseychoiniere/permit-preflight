/**
 * The wording for the "Mapped Environmental / Site Constraints" section, shared by the web report and the PDF. A map that did not answer is said to be unchecked:
 * it is neither an indication that the condition is present nor a clean result.
 */

export interface CriticalAreaDisplayInput {
  hazardType: string;
  mappedIntersectionResult: "INTERSECTS" | "NO_INTERSECTION" | "INDETERMINATE";
  sourceLayers?: { individual: { answered: boolean } };
  advisoryStatus: "ADVISORY_ONLY" | "MAP_DISPOSITIVE";
}

export const ECA_SECTION_TITLE = "Mapped Environmental / Site Constraints";
export const ECA_UNAVAILABLE_NOTICE = "Seattle's critical-area maps could not be read for this report, so whether any mapped condition (such as steep slope, landslide, flood-prone or wetland) applies to this property is not known. Ask SDCI before relying on this report.";

const ADVISORY = "This map layer is advisory-only - authoritative confirmation from SDCI is still required before treating this as a confirmed condition.";
const DISPOSITIVE = "This is a map-dispositive layer - the mapped result may be relied on as evidence, subject to the source's own vintage and tolerance.";
const UNANSWERED = "This map did not answer when the report was made, so whether it applies to this property is not known. Ask SDCI.";

export const hazardTitle = (hazardType: string): string => hazardType.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

export function criticalAreaCard(f: CriticalAreaDisplayInput): { title: string; badge: string; unanswered: boolean; advisoryBadge?: string; text: string } {
  // The same test as spatial-analysis/eca.ts's isUnansweredHazard, over the stored evidence shape.
  const unanswered = f.mappedIntersectionResult === "INDETERMINATE" && f.sourceLayers?.individual.answered === false;
  const title = hazardTitle(f.hazardType);
  if (unanswered) return { title, badge: "NOT CHECKED", unanswered, text: UNANSWERED };
  return {
    title,
    badge: f.mappedIntersectionResult === "INTERSECTS" ? "MAPPED INTERSECTION" : "INDETERMINATE",
    unanswered,
    ...(f.advisoryStatus === "ADVISORY_ONLY" ? { advisoryBadge: "ADVISORY MAP DATA" } : {}),
    text: f.advisoryStatus === "ADVISORY_ONLY" ? ADVISORY : DISPOSITIVE,
  };
}

export const cleanHazardsSentence = (hazardTypes: string[]): string => `No mapped ${hazardTypes.map((h) => hazardTitle(h).toLowerCase()).join(", ")} conditions detected on this parcel.`;
