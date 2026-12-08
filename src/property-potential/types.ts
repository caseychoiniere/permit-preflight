/**
 * Property Development Potential (2026-12): a whole-property answer to "what could be built here, and what might stand in the way?". It composes what the
 * platform already knows - the zoning resolution, the ACTIVE rules each project type uses, parcel and building-outline facts, mapped critical areas - and adds
 * no regulatory engine of its own. Every number a customer sees is read from an ACTIVE rule row (with its citation and id) or is plain arithmetic on a parcel
 * fact; a statement no rule or fact supports is never made.
 *
 * Two kinds of answer are kept apart, always:
 *   PROPERTY-LEVEL     what is true of the lot (the zone allows the use, the lot area, how much lot coverage is left, what is mapped on it)
 *   PLACEMENT-LEVEL    what depends on exactly where a structure would stand (setbacks, separation, height at a lot line) - the limit is shown, never an answer
 */

export type OpportunityType = "adu" | "garage" | "shed" | "deck" | "fence";

/** How an opportunity looks at the property level. Summarizes the facts attached to it; never replaces them. */
export const PotentialStatus = {
  /** The zone allows it and nothing found at the property level stands in the way (exact feasibility still depends on placement). */
  STRONG_CANDIDATE: "STRONG_CANDIDATE",
  /** The zone allows it, with property-level constraints to work through (mapped critical areas, limited room, a split zone, an overlay). */
  POSSIBLE_WITH_CONSTRAINTS: "POSSIBLE_WITH_CONSTRAINTS",
  /** A fact needed to say more could not be established; the report says which. */
  REQUIRES_VERIFICATION: "REQUIRES_VERIFICATION",
  /** A property-level fact makes it very difficult. */
  MAJOR_CONSTRAINT_IDENTIFIED: "MAJOR_CONSTRAINT_IDENTIFIED",
  /** The governing code makes it inapplicable here (source-verified), never merely "not built yet". */
  NOT_APPLICABLE: "NOT_APPLICABLE",
  /** Permit Preflight does not yet cover the rules for it in this zone. This says nothing about whether it is possible. */
  NOT_YET_SUPPORTED: "NOT_YET_SUPPORTED",
} as const;
export type PotentialStatus = (typeof PotentialStatus)[keyof typeof PotentialStatus];

/** One thing known, with where it comes from. */
export interface PotentialFact {
  text: string;
  /** SMC citation or data source this rests on. */
  citation?: string;
  /** The ACTIVE rule row it came from (for provenance), when it came from one. */
  ruleId?: string;
  /** Further rule rows the same sentence rests on. */
  alsoRuleIds?: string[];
}

/** A limit read from an ACTIVE rule. `placementDependent` limits are shown as limits only: whether a design meets them depends on where it stands. */
export interface LimitRow {
  label: string;
  value: string;
  citation?: string;
  ruleId?: string;
  placementDependent: boolean;
  /** Further rule rows the same sentence rests on. */
  alsoRuleIds?: string[];
}

export interface Opportunity {
  type: OpportunityType;
  title: string;
  status: PotentialStatus;
  /** One or two plain sentences saying why the status is what it is. */
  summary: string;
  favorable: PotentialFact[];
  constraints: PotentialFact[];
  unresolved: PotentialFact[];
  limits: LimitRow[];
  /** Whether a detailed screening of a specific design (the existing project report) can be started for this property. */
  drillDown: { projectType: OpportunityType; available: boolean; unavailableReason?: string };
}

export interface PropertyOverview {
  zoning: {
    status: "RESOLVED" | "AMBIGUOUS" | "UNRESOLVED" | "UNAVAILABLE";
    /** Designations as published, largest share first, with the share of the lot. */
    designations: { label: string; share: number; familyName: string }[];
    note?: string;
  };
  lotAreaSqFt?: number;
  /** King County's recorded present use, in plain words (absent on reports made before it was recorded). */
  presentUse?: string;
  existing: { available: boolean; buildingCount?: number; mappedFootprintSqFt?: number; mappedCoveragePercent?: number; caveat?: string; unavailableReason?: string };
  /** What is mapped on or around the property that can limit building (critical areas); empty when none is mapped. */
  mappedConstraints: PotentialFact[];
  /** False when the critical-area layer could not be retrieved: an empty `mappedConstraints` then means "unknown", never "none". */
  mappedConstraintsChecked: boolean;
  /** Hazard layers that were retrieved but could not place the property inside or outside the mapped area, or did not answer (absent on older results). */
  undeterminedHazards?: { names: string[]; of: number };
  /** False when the City's landmark lookup did not answer: the absence of a landmark overlay then means "unknown" (absent on older results). */
  landmarkChecked?: boolean;
  /** Overlays and districts the property is in, whose own rules Permit Preflight does not cover. */
  overlayNotes: string[];
}

export interface PropertyPotentialResult {
  version: 1;
  /** The King County parcel (PIN) this result is for: the key that saved properties, comparison and bulk evaluation will use. A public identifier, not personal data. */
  parcelId: string;
  overview: PropertyOverview;
  /** What stands out as difficult for the property as a whole, short of a major constraint (absent on results stored before 2026-12-02). */
  difficulties?: string[];
  /** ADU first; then the others. */
  opportunities: Opportunity[];
  /** Property-wide constraints, stated once (not repeated under every opportunity). */
  propertyConstraints: PotentialFact[];
  /** What to investigate before spending money, deduplicated, most consequential first. */
  verificationItems: string[];
  /** What Permit Preflight does not cover for this property, so a gap is never read as a "yes". */
  coverageLimitations: string[];
  /** Counts by status, for the report's opening line and for analytics (no property data). */
  statusCounts: Record<PotentialStatus, number>;
  /** The ACTIVE rule rows this result was read from. */
  ruleVersionsUsed: string[];
}

export const POTENTIAL_STATUS_LABEL: Record<PotentialStatus, string> = {
  STRONG_CANDIDATE: "No lot-level obstacle found",
  POSSIBLE_WITH_CONSTRAINTS: "Possible, with constraints",
  REQUIRES_VERIFICATION: "Needs verification",
  MAJOR_CONSTRAINT_IDENTIFIED: "Major constraint identified",
  NOT_APPLICABLE: "Not applicable here",
  NOT_YET_SUPPORTED: "Not yet covered",
};

export const OPPORTUNITY_TITLE: Record<OpportunityType, string> = {
  adu: "Accessory dwelling unit (ADU)",
  garage: "Detached garage",
  shed: "Shed or other accessory structure",
  deck: "Deck",
  fence: "Fence",
};

/** ADU first: it is expected to be the highest-value use, and is never buried beneath the lower-value accessory projects. */
export const OPPORTUNITY_ORDER: OpportunityType[] = ["adu", "garage", "shed", "deck", "fence"];
