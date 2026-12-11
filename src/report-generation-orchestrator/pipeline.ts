/**
 * Report Generation Orchestrator Service - Workflow 4 (business-logic-model.md). The only place
 * Property Intelligence, Spatial Analysis, and the Regulatory Rules Engine are invoked, and the
 * only caller of the production PostGIS adapter. Runs the full pipeline for one already-claimed
 * ReportGenerationJob.
 */

import { eq, and } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { screeningRequests, regulatoryRules, inferencePolicies, orders, type ReportGenerationJobRow } from "../db/schema.js";
import { configurationRevision } from "../screening-request/revision.js";
import type { AduProjectConfiguration, DeckProjectConfiguration, ExistingPropertyScreeningRequestSnapshot, FenceProjectConfiguration, GarageProjectConfiguration, ShedProjectConfiguration, VacantLandScreeningRequestSnapshot } from "../screening-request/types.js";
import { LotLineRoleStatus, MultipleFrontageAnswer, ProjectType, WorkflowType } from "../screening-request/types.js";
import { hydrateScreeningRequestSnapshot } from "../screening-request/hydrate.js";
import { assemblePropertyContext, type FactRetriever } from "../property-intelligence/assemble.js";
import { createKingCountyParcelGeometryRetriever } from "../property-intelligence/king-county-parcel-geometry.js";
import { createSeattleBuildingOutlinesRetriever } from "../property-intelligence/seattle-building-outlines.js";
import { createSeattleEcaRetriever, unansweredSeattleEcaFindings } from "../property-intelligence/seattle-eca.js";
import { isUnansweredHazard } from "../spatial-analysis/eca.js";
import { createKingCountyPresentUseRetriever } from "../property-intelligence/king-county-present-use.js";
import type { PresentUseFactValue } from "../property-intelligence/king-county-present-use.js";
import { createSeattleFrequentTransitRetriever, createSeattleLandmarkRetriever, createSeattleZoningRetriever, queryZoningForPolygon } from "../property-intelligence/seattle-zoning.js";
import type { FrequentTransitFactValue, LandmarkFactValue, ZoningFactValue } from "../property-intelligence/seattle-zoning.js";
import { ADJACENCY_BUFFER_FT, MIN_COVERED_FRACTION, buildZoningContext } from "../zoning/context.js";
import { ZoneFamily } from "../zoning/designation.js";
import type { ZoningContext } from "../zoning/context.js";
import { resolveApplicableRules } from "../zoning/resolve.js";
import { deriveIsInRequiredSetbackMf } from "../regulatory-rules-engine/evaluate-multifamily-accessory.js";
import type { MfAccessoryHeightSpec } from "../regulatory-rules-engine/evaluate-multifamily-accessory.js";
import {
  classifyExistingStructures,
  findPrimaryDwelling,
  buildExistingStructureCoverageFact,
  type ExistingStructure,
  type PrimaryDwellingSelectionInput,
  type RawBuildingFootprint,
  type ExistingStructureCoverageFact,
} from "../property-intelligence/existing-structures.js";
import { AvailabilityState, getFact } from "../property-intelligence/types.js";
import type { PropertyFact } from "../property-intelligence/types.js";
import { recordIngestionResult } from "../data-source-registry/index.js";
import type { EvidenceQuality } from "../property-intelligence/types.js";
import type { CriticalAreaFinding, GeographicPoint, Polygon } from "../spatial-analysis/types.js";
import {
  bufferPolygon,
  computeRearAxisPositions,
  computeBuildableEnvelope,
  computeDistanceToDwelling,
  computeEcaExclusionGeometry,
  computeExistingStructureCoverageSqFt,
  computeParcelAreaSqFt,
  computeSetbackConstrainedArea,
  computeSetbackDistances,
  computeSetbackDistancesForFootprint,
  computeFootprintInsideFraction,
  transformPolygonToWgs84,
} from "../spatial-analysis/postgis-adapter.js";
import { evaluateProject, isCriticalAreaFinding, evaluateEcaLotAreaAdjustment } from "../regulatory-rules-engine/evaluate.js";
import { evaluateFence } from "../regulatory-rules-engine/evaluate-fence.js";
import { assembleFenceEvidence } from "./fence-evidence.js";
import { evaluateDeck } from "../regulatory-rules-engine/evaluate-deck.js";
import type { DeckProjectDetails } from "../regulatory-rules-engine/deck-types.js";
import { assembleDeckEvidence } from "./deck-evidence.js";
import { evaluateAdu, MIN_FOOTPRINT_INSIDE_FRACTION } from "../regulatory-rules-engine/evaluate-adu.js";
import type { AduProjectDetails } from "../regulatory-rules-engine/adu-types.js";
import { assembleAduEvidence } from "./adu-evidence.js";
import type { FenceEvaluationOutcome, FenceProjectDetails } from "../regulatory-rules-engine/fence-types.js";
import { evaluateVacantLand, findActiveScenarioRule, SCENARIO_DEFINITIONS, toAppliedRuleRef } from "../regulatory-rules-engine/evaluate-vacant-land.js";
import type { VacantLandSetbackRuleSpec } from "../regulatory-rules-engine/evaluate-vacant-land.js";
import { EvaluationStatus } from "../regulatory-rules-engine/types.js";
import type { LotCoverageFacts, ProjectDetails, ShedProjectDetails, ShedLotCoverageFacts, Finding } from "../regulatory-rules-engine/types.js";
import type { BuildableEnvelopeFacts, DensityFacts, LotLineRoles } from "../regulatory-rules-engine/vacant-land-types.js";
import { LifecycleState, toApplicabilityScope } from "../regulatory-rule-governance/types.js";
import type { RegulatoryRule, InferencePolicy } from "../regulatory-rule-governance/types.js";
import { CandidateParcelSource, ParcelIdentityProvenance, ParcelResolutionStatus } from "../parcel-resolution/types.js";
import { assessPropertyPotential } from "../property-potential/assess.js";
import { classifyPresentUse } from "../property-potential/present-use.js";
import { PotentialStatus } from "../property-potential/types.js";
import { isPropertyPotentialCoverageReady } from "../screening-request/authorization.js";
import type { PresentUse } from "../property-potential/present-use.js";
import type { ExistingDevelopment } from "../property-potential/assess.js";
import { CORE_CLAIMS } from "../zoning/core-claims.js";
import type { CoreProjectType } from "../zoning/core-claims.js";
import { listActiveRulesForProject } from "../regulatory-rule-governance/repository.js";
import type { ExplanationResult } from "../report-explanation/index.js";
import { remapEvidenceRefs } from "../report-explanation/structured.js";
import { createEvidenceReportArtifact } from "../evidence-report-artifact/index.js";
import { markJobComplete, markJobFailed } from "../report-generation-job/repository.js";
import { withStageTiming } from "./stage-timing.js";
import { logger } from "../shared/logger.js";
import { describeUnderlyingError } from "../db/read-retry.js";
import type { ConfirmedParcelResolution } from "../property-intelligence/assemble.js";

export interface PipelineDependencies {
  /** Product-correctness correction (2026-08-28): a self-contained operation, not a raw
   * AiCompletionClient - the caller (report-generation-workflow.ts's runPipelineStep,
   * generate-prototype-report.ts) owns constructing the real Anthropic client AND calling
   * explainFindings entirely within its own execution (see
   * report-explanation/anthropic-wiring.ts's generateReportExplanation), so this pipeline never
   * sees, holds, or forwards an API key or client object - only a plain callback that returns the
   * already-serializable ExplanationResult. Injectable in tests with a fake implementation, same
   * as the AiCompletionClient it replaced. */
  generateExplanation?: (findings: Finding[]) => Promise<ExplanationResult>;
  /**
   * TEST ONLY: additional rules evaluated as ACTIVE alongside the database's, so a rule set that is APPROVED but not yet active can be exercised through the real
   * pipeline against real parcels without being written to the database or activated. Never set by the workflow runner; the rules it adds are recorded in the
   * artifact like any applied rule, so a report produced this way is identifiable.
   */
  testOnlyExtraActiveRules?: RegulatoryRule[];
}

/** The database's ACTIVE rows for the project type, as rules, plus any test-only extras for the same project type. */
function withExtraRules(rows: (typeof regulatoryRules.$inferSelect)[], projectType: string, deps: PipelineDependencies): RegulatoryRule[] {
  return [...rowsToRegulatoryRules(rows), ...(deps.testOnlyExtraActiveRules ?? []).filter((r) => r.applicableProjectType === projectType)];
}

/** The three Unit 6B evidence-entry constructors runReportGenerationPipeline uses, extracted so the
 * dev report-preview harness builds its evidence through the SAME functions (and the caveat's
 * provenance path the PDF renderer reads is therefore the production one, not a re-typed copy). */
export function permitRequirementEvidenceEntry(outcome: { permitRequirement?: unknown }) {
  return outcome.permitRequirement ? { factType: "shed-permit-requirement", value: outcome.permitRequirement, provenance: {} } : undefined;
}
export function existingStructureCoverageEvidenceEntry(fact: ExistingStructureCoverageFact) {
  return { factType: "existing-structure-coverage", value: fact, provenance: { qualityCaveat: fact.overCountCaveat } };
}
export function shedLotCoverageEvidenceEntry(outcome: { shedLotCoverage?: unknown }) {
  return outcome.shedLotCoverage ? { factType: "shed-lot-coverage", value: outcome.shedLotCoverage, provenance: {} } : undefined;
}

/** The exact findings-collection construction used at the persistence/explanation boundary in
 * runReportGenerationPipeline, extracted as a pure function so the P2b fold-in is directly
 * testable without a database (same pattern as selectFindingsForExplanation below). Appends
 * `accessoryHeightLimitFinding` (P2b) to the ordinary findings when present; never folds in
 * `permitRequirement`, which reaches the artifact only via its own evidence entry. */
export function assembleFindingsToPersist(outcome: { findings: Finding[]; accessoryHeightLimitFinding?: Finding }): Finding[] {
  return outcome.accessoryHeightLimitFinding ? [...outcome.findings, outcome.accessoryHeightLimitFinding] : outcome.findings;
}

/**
 * Maintenance correction (2026-09-15) - the exact boundary between a full EvaluationOutcome's
 * findings and what Report Explanation's free-text synthesis is given. The individual per-hazard
 * "Critical area: X" findings are excluded entirely - they already have a correct, dedicated,
 * structurally-precise presentation (ReportView's "Mapped Environmental / Site Constraints"
 * section, which reads the raw environmental-constraints evidence fact directly and preserves the
 * KNOWN/REQUIRES_VERIFICATION distinction), and handing all of them to free-text synthesis is what
 * previously invited the LLM to blend differently-classified findings into one undifferentiated
 * claim not present in any individual finding's own basis. Exported (rather than inlined at the
 * call site) so this exact boundary is directly, deterministically testable.
 *
 * Deliberately narrow: this touches only the flat `Finding[]` handed to explanation. It never
 * reads or modifies `EvaluationOutcome.evidence`, `.permitRequirement`, or `.shedLotCoverage` -
 * those are separate fields on the outcome this function never receives, so the full, unabridged
 * `outcome.findings` (including every ECA finding) persisted into the immutable artifact, and any
 * derived permit/lot-coverage aggregate, are structurally unaffected by this filter regardless of
 * what it does.
 */
export function selectFindingsForExplanation(findings: Finding[]): Finding[] {
  return findings.filter((f) => !isCriticalAreaFinding(f.subject));
}

/**
 * Report Explanation for one report, with durable evidence references. The model is given `explained` (which can be a filtered subset of what is persisted, in generation
 * order); its items' `evidenceRefs` come back as indices into that list, which is transient. They are remapped here to indices into `persisted`, the findings array
 * stored in the immutable artifact, so each explanation item stays traceable to the exact stored finding. Never fails the job (BR-U2-8): unavailable stays unavailable.
 */
export async function explainWithDurableRefs(
  deps: PipelineDependencies,
  jobId: string,
  explained: Finding[],
  persisted: Finding[]
): Promise<ExplanationResult> {
  if (!deps.generateExplanation) return { outcome: "UNAVAILABLE", reason: "No Report Explanation client configured." };
  const result = await withStageTiming("REPORT_EXPLANATION", jobId, () => deps.generateExplanation!(explained));
  return result.outcome === "AVAILABLE" ? { outcome: "AVAILABLE", explanation: remapEvidenceRefs(result.explanation, explained, persisted) } : result;
}

/** Maintenance correction (2026-09-15, RC-4/RC-7) - the exact, exhaustive set of reasons
 * distanceToDwellingFt can be unavailable, extracted as a pure function so each branch is
 * directly testable without a database. Exactly one case applies per evaluation - never guessed,
 * never conflated with setbackEvidenceGapReason (a completely independent cause, since dwelling
 * separation no longer depends on lot-line roles at all). Returns undefined only for the
 * PRIMARY_DWELLING_FOUND case, where distanceToDwellingFt was actually computed and no
 * REQUIRES_VERIFICATION finding results at all. */
export type DwellingSeparationEvidenceGapCase =
  | { case: "PRIMARY_DWELLING_FOUND" }
  | { case: "SELECTION_NOT_MATCHED" }
  | { case: "NO_SELECTION_MADE" }
  | { case: "BUILDING_OUTLINES_UNAVAILABLE" }
  | { case: "NO_FOOTPRINT" };

/** Maintenance correction (2026-09-15, RC-7) - derives WHICH case applies from the real, raw
 * pipeline preconditions, as its own pure function directly testable against every realistic
 * combination - not merely a lookup from an already-chosen case (the prior, incomplete
 * extraction). Mirrors the exact real branching pipeline.ts's shed-only building-intelligence
 * block already performs. */
export interface DwellingSeparationEvidenceGapContext {
  /** buildingFootprintsFact was AVAILABLE with a real value AND footprintProjected exists - the
   * precondition Building Intelligence v1's classification step itself requires. */
  buildingFootprintsAvailable: boolean;
  /** The shed's own proposed footprint was actually constructed (independent of lot-line roles -
   * see computeSetbackDistances). */
  footprintProjected: boolean;
  /** A primary dwelling was matched among this generation's freshly-classified structures. */
  primaryDwellingFound: boolean;
  /** The customer's stored selection status, from configuration - "SELECTED" or absent/other. */
  primaryDwellingSelectionStatus: "SELECTED" | undefined;
}

export function selectDwellingSeparationEvidenceGapCase(ctx: DwellingSeparationEvidenceGapContext): DwellingSeparationEvidenceGapCase["case"] {
  if (ctx.primaryDwellingFound) return "PRIMARY_DWELLING_FOUND";
  if (ctx.buildingFootprintsAvailable) {
    return ctx.primaryDwellingSelectionStatus === "SELECTED" ? "SELECTION_NOT_MATCHED" : "NO_SELECTION_MADE";
  }
  if (ctx.footprintProjected) return "BUILDING_OUTLINES_UNAVAILABLE";
  return "NO_FOOTPRINT";
}

export function deriveDwellingSeparationEvidenceGapReason(ctx: DwellingSeparationEvidenceGapCase): string | undefined {
  switch (ctx.case) {
    case "PRIMARY_DWELLING_FOUND":
      return undefined;
    case "SELECTION_NOT_MATCHED":
      // The user selected a specific building during configuration, but it's not among the
      // footprints this fresh, generation-time re-fetch returned (removed/redrawn upstream, or a
      // genuinely stale selection) - never guessed at or silently re-mapped to a different
      // footprint (classifyExistingStructures' own hard invariant). Also reused verbatim as
      // dwellingSelectionNotMatchedExplanation's own evidence-fact text - one source of truth.
      return (
        "The building you previously selected as the primary dwelling could not be matched against the current Seattle Building Outlines data, " +
        "so dwelling separation could not be evaluated for this report. Other applicable findings below are unaffected."
      );
    case "NO_SELECTION_MADE":
      return "No primary dwelling was selected during configuration, so the separation distance could not be computed.";
    case "BUILDING_OUTLINES_UNAVAILABLE":
      return "Building footprint data for this property was not available, so a primary dwelling could not be identified.";
    case "NO_FOOTPRINT":
      return "The shed's proposed placement was not established, so dwelling separation could not be evaluated.";
  }
}

/** Maintenance correction (2026-09-17, founder correction after reviewer escalation
 * ccf1dee8-392a-416a-82d4-82222a837446 - reviewer-caught gap: the front/rear/side role-gap-reason
 * derivation lived inline in `runReportGenerationPipeline`, untestable without a real DB. Extracted
 * as a pure function, matching this module's own established `selectDwellingSeparationEvidenceGapCase`/
 * `deriveDwellingSeparationEvidenceGapReason` pattern exactly, so the actual derivation logic
 * `evaluateSideFrontSetback`/`evaluateRearSetback` depend on is independently unit-testable. */
export interface StreetFrontageRoleGapContext {
  multipleFrontageAnswer: MultipleFrontageAnswer | undefined;
  rearAlsoFacesStreet: boolean | undefined;
  /** True whenever `SetbackDistances.unresolvedStreetFrontageDistancesFt` is non-empty - i.e. at
   * least one SPECIFIC confirmed-street edge (side or rear) exists whose role cannot be resolved
   * from parcel-boundary geometry alone. */
  hasUnresolvedStreetFrontage: boolean;
}

export interface StreetFrontageRoleGapReasons {
  frontRoleEvidenceGapReason?: string;
  rearRoleEvidenceGapReason?: string;
  sideRoleEvidenceGapReason?: string;
}

export function deriveStreetFrontageRoleGapReasons(ctx: StreetFrontageRoleGapContext): StreetFrontageRoleGapReasons {
  const answeredNotSure = ctx.multipleFrontageAnswer === MultipleFrontageAnswer.NOT_SURE;
  const reasons: StreetFrontageRoleGapReasons = {};

  // Front: uncertain whenever a SPECIFIC confirmed-street edge exists (its role genuinely can't be
  // resolved from parcel geometry alone), OR the customer answered NOT_SURE (an as-yet-unconfirmed
  // additional street can't be ruled out either).
  if (ctx.hasUnresolvedStreetFrontage) {
    reasons.frontRoleEvidenceGapReason =
      "current Seattle code cannot confirm from this property's boundary geometry alone whether the actual streets involved make this a mandatory through-lot front line (SMC 23.44.090.B) or leave the front-line determination to the City's Director of Construction & Inspections (SMC 23.84A.024) - see the additional street frontage finding.";
  } else if (answeredNotSure) {
    reasons.frontRoleEvidenceGapReason =
      "you indicated you're not sure whether this property has street frontage on more than one side - until that's confirmed, whether your indicated front line is definitively the code-defined front line cannot be established.";
  }

  // Rear: uncertain whenever the customer specifically confirmed it also faces a street
  // (rearAlsoFacesStreet - this is itself one of the edges reflected in
  // hasUnresolvedStreetFrontage/frontRoleEvidenceGapReason above, so both are always set together
  // for this case), or when NOT_SURE (rear could secretly be a second street too - not ruled out).
  if (ctx.rearAlsoFacesStreet) {
    reasons.rearRoleEvidenceGapReason =
      "your rear property line was confirmed to also face a street, and current Seattle code cannot confirm from parcel geometry alone whether that makes it a through-lot front line (SMC 23.44.090.B) or a Director-determined front line (SMC 23.84A.024), or leaves it as an ordinary rear line - see the additional street frontage finding.";
  } else if (answeredNotSure) {
    reasons.rearRoleEvidenceGapReason =
      "you indicated you're not sure whether this property has street frontage on more than one side, which could include your rear line - until that's confirmed, the ordinary rear-setback standard cannot be confidently applied.";
  }

  // Side: NOT_SURE must not behave like NO. A specific YES-confirmed street edge is already
  // excluded from distanceToSideLotLineFt's minimum by computeSetbackDistances itself
  // (postgis-adapter.ts), so every OTHER side edge stays confidently ordinary under YES (the
  // customer affirmatively did not mark it) - no gap reason needed there. Under NOT_SURE, nothing
  // was confirmed either way, so NONE of the side edges can be confidently called ordinary.
  if (answeredNotSure) {
    reasons.sideRoleEvidenceGapReason =
      "you indicated you're not sure whether this property has street frontage on more than one side - until that's confirmed, none of your side property lines can be confidently treated as ordinary (non-street-facing) side lines.";
  }

  return reasons;
}

/**
 * Unit 6B Capability B - P2b's `isInRequiredSetback` bounded-band derivation (founder-directed
 * current-code research + founder-approved corrected design, 2026-09-23 - full citations and
 * reasoning in `aidlc-docs/decisions/2026-09-17-side-street-setback-current-code-research.md`'s
 * "Correction (2026-09-23, same day)" section). Every threshold below is drawn directly from
 * Table A for SMC 23.44.090's quoted text - none invented. `REAR_SETBACK`/
 * `SIDE_FRONT_SETBACK_STANDARD`'s own ACTIVE rule minimums are deliberately never reused here -
 * `REAR_SETBACK.minFt` in particular is sourced from 23.44.090.I.2's distinct accessory-structure
 * placement exception, a different figure than Table A's general Rear-row boundary this function
 * needs.
 *
 * Two guards (Chapter 23.53 additional-setback applicability; the Queen Anne Boulevard special-
 * frontage exception) can never currently be satisfied - no right-of-way/street-width fact exists
 * anywhere in this codebase, and no street-name/address evidence survives past initial parcel
 * resolution - so a `DEFINITELY_OUTSIDE` boundary conclusion is unreachable with today's inputs.
 * This is an honest, disclosed consequence of a genuine evidence gap, not a defect: extending this
 * function's own inputs (dwelling-unit count, frequent-transit-service-area status, street-name/
 * address data, right-of-way data) is real future work, not a zero-code-change activation.
 */
type BoundaryRequiredSetbackStatus = { status: "DEFINITELY_INSIDE" } | { status: "DEFINITELY_OUTSIDE" } | { status: "REQUIRES_VERIFICATION"; reasons: string[] };

function evaluateFrontRequiredSetbackBand(distanceToFrontLotLineFt: number | undefined, frontRoleEvidenceGapReason: string | undefined): BoundaryRequiredSetbackStatus {
  if (distanceToFrontLotLineFt === undefined || frontRoleEvidenceGapReason !== undefined) {
    return { status: "REQUIRES_VERIFICATION", reasons: ["front lot-line regulatory role unresolved"] };
  }
  if (distanceToFrontLotLineFt < 10) return { status: "DEFINITELY_INSIDE" };
  if (distanceToFrontLotLineFt >= 15) {
    // Queen Anne Boulevard guard - Table A for 23.44.090's front-setback footnote 2. Never
    // ruled out: no street-name/address evidence is persisted anywhere past initial parcel
    // resolution in this codebase.
    return { status: "REQUIRES_VERIFICATION", reasons: ["special Queen Anne Boulevard frontage unresolved (no street-name evidence available)"] };
  }
  return { status: "REQUIRES_VERIFICATION", reasons: ["dwelling-unit count needed to select the 10ft vs 15ft front setback"] };
}

function evaluateRearRequiredSetbackBand(
  distanceToRearLotLineFt: number | undefined,
  rearRoleEvidenceGapReason: string | undefined
): BoundaryRequiredSetbackStatus {
  if (distanceToRearLotLineFt === undefined || rearRoleEvidenceGapReason !== undefined) {
    return { status: "REQUIRES_VERIFICATION", reasons: ["rear lot-line regulatory role unresolved"] };
  }
  if (distanceToRearLotLineFt < 5) return { status: "DEFINITELY_INSIDE" };
  // Chapter 23.53 guard applies whether the rear line is alley-abutting (Table A's own rear
  // setback drops to 0, but 23.44.090.C reserves additional Chapter 23.53 setbacks that this
  // codebase has no evidence to rule out) or the distance already clears Table A's largest
  // possible non-alley figure (15ft) - never DEFINITELY_OUTSIDE either way with today's evidence.
  return { status: "REQUIRES_VERIFICATION", reasons: ["additional Chapter 23.53 setback applicability unresolved"] };
}

function evaluateSideRequiredSetbackBand(distanceToSideLotLineFt: number | undefined, sideRoleEvidenceGapReason: string | undefined): BoundaryRequiredSetbackStatus {
  if (distanceToSideLotLineFt === undefined || sideRoleEvidenceGapReason !== undefined) {
    return { status: "REQUIRES_VERIFICATION", reasons: ["side lot-line regulatory role unresolved"] };
  }
  if (distanceToSideLotLineFt < 3) return { status: "DEFINITELY_INSIDE" };
  if (distanceToSideLotLineFt >= 5) {
    return { status: "REQUIRES_VERIFICATION", reasons: ["additional Chapter 23.53 setback applicability unresolved"] };
  }
  return { status: "REQUIRES_VERIFICATION", reasons: ["side distance falls in the unresolved 3-5ft band pending frequent-transit-service-area status"] };
}

export interface RequiredSetbackDerivationContext {
  distanceToFrontLotLineFt: number | undefined;
  distanceToRearLotLineFt: number | undefined;
  distanceToSideLotLineFt: number | undefined;
  frontRoleEvidenceGapReason: string | undefined;
  rearRoleEvidenceGapReason: string | undefined;
  sideRoleEvidenceGapReason: string | undefined;
}

export interface RequiredSetbackDerivationResult {
  isInRequiredSetback: boolean | undefined;
  requiredSetbackEvidenceGapReasons: string[] | undefined;
}

export function deriveIsInRequiredSetback(ctx: RequiredSetbackDerivationContext): RequiredSetbackDerivationResult {
  const boundaries = [
    evaluateFrontRequiredSetbackBand(ctx.distanceToFrontLotLineFt, ctx.frontRoleEvidenceGapReason),
    evaluateRearRequiredSetbackBand(ctx.distanceToRearLotLineFt, ctx.rearRoleEvidenceGapReason),
    evaluateSideRequiredSetbackBand(ctx.distanceToSideLotLineFt, ctx.sideRoleEvidenceGapReason),
  ];

  if (boundaries.some((b) => b.status === "DEFINITELY_INSIDE")) {
    return { isInRequiredSetback: true, requiredSetbackEvidenceGapReasons: undefined };
  }
  if (boundaries.every((b) => b.status === "DEFINITELY_OUTSIDE")) {
    return { isInRequiredSetback: false, requiredSetbackEvidenceGapReasons: undefined };
  }
  const reasons = boundaries.flatMap((b) => (b.status === "REQUIRES_VERIFICATION" ? b.reasons : []));
  return { isInRequiredSetback: undefined, requiredSetbackEvidenceGapReasons: reasons };
}

/** Runs the full pipeline for one claimed (IN_PROGRESS) job. Never throws for an ordinary
 * degradation (e.g. missing evidence, unavailable explanation) - only for a genuinely
 * unrecoverable error, which the caller (the poller) turns into markJobFailed. */
export async function runReportGenerationPipeline(db: Db, job: ReportGenerationJobRow, deps: PipelineDependencies = {}): Promise<void> {
  try {
    const [screeningRequest] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, job.screeningRequestId));
    if (!screeningRequest?.snapshot) {
      await markJobFailed(db, job.id, "Referenced ScreeningRequest has no snapshot - cannot generate against a live/unauthorized request.");
      return;
    }
    // NFR-U5-4 (Code Generation review correction) - a real boundary hydration, not a TypeScript
    // `as` cast on a jsonb column value. Fails closed (markJobFailed) on an invalid/unrecognized
    // persisted shape rather than coercing it into a domain object.
    const hydrated = hydrateScreeningRequestSnapshot(screeningRequest.snapshot);
    if (hydrated.outcome === "INVALID") {
      await markJobFailed(db, job.id, `Persisted ScreeningRequest snapshot failed shape validation: ${hydrated.issues.join("; ")}`);
      return;
    }
    const snapshot = hydrated.snapshot;

    // Revision-bound purchase: what is about to be generated must be exactly what the order bought. The order carries the revision of the configuration and terms the customer reviewed; it is
    // recomputed here from the stored snapshot and the order's own price. A disagreement means the paid order, the snapshot and the terms do not describe one purchase: fail (and so refund)
    // rather than deliver a report for something the customer did not buy. Orders from before revision-bound checkout carry none and are not checked.
    const authorization = job.generationAuthorization as { type?: string; orderId?: string };
    if (authorization.type === "VERIFIED_PAYMENT" && authorization.orderId) {
      const [purchase] = await db.select({ revision: orders.configurationRevision, priceCents: orders.priceCents, currency: orders.currency }).from(orders).where(eq(orders.id, authorization.orderId));
      if (purchase?.revision && purchase.revision !== configurationRevision(screeningRequest.snapshot, { priceCents: purchase.priceCents, currency: purchase.currency })) {
        await markJobFailed(db, job.id, "The configuration the customer purchased does not match the stored purchase snapshot - the order is refunded rather than fulfilled.");
        return;
      }
    }

    // Property Intelligence - retrieves parcel geometry (King County parcel-polygon layer, this
    // unit's new retriever) and any other facts. Never invoked pre-authorization (BR-U2-1/BR-U2-3).
    // Shared by both workflows (Unit 5) - Property Resolution has no workflow-specific behavior, a
    // resolved parcel is a resolved parcel regardless of which journey follows it (Workflow U5-1).
    const resolvedParcel = { parcelId: snapshot.confirmedParcelId, source: CandidateParcelSource.ADDRESS_GEOCODE, characteristics: {} };
    const confirmedParcel: ConfirmedParcelResolution = {
      status: ParcelResolutionStatus.CONFIRMED,
      confirmedParcel: resolvedParcel,
      candidates: [resolvedParcel],
      // Only confirmedParcelId is persisted on ScreeningRequest (never the original resolution
      // result), so the real identityProvenance (ALGORITHMIC vs. USER_CONFIRMED - product-
      // correctness amendment 2026-08-27) is not retained past checkout and cannot be reconstructed
      // here. This is a disclosed, inert placeholder - assemblePropertyContext (the only consumer
      // of this value) never reads identityProvenance; it exists purely to satisfy the type.
      identityProvenance: ParcelIdentityProvenance.ALGORITHMIC,
    };
    // Building intelligence v1 - Seattle Building Outlines are only ever needed for a shed's own
    // DWELLING_SEPARATION fact (a garage has no equivalent field or rule; vacant land has no
    // placed structure to measure from at all) - scoped here rather than fetched unconditionally,
    // so garage/vacant-land requests never pay for a network call they can't use.
    const retrievers: FactRetriever[] = [createKingCountyParcelGeometryRetriever()];
    // Unit 7 - a fence needs no Building Outlines, but the ECA layer is retrieved for its one use:
    // disclosing mapped flood-prone context next to the permit determination (never deciding it).
    // Unit 11 Slice 1 - every existing-property project type is evaluated under Neighborhood Residential
    // rules, so the parcel's zoning (and landmark status) is retrieved to verify that applicability.
    if (snapshot.workflowType === WorkflowType.EXISTING_PROPERTY) {
      retrievers.push(createSeattleZoningRetriever(), createSeattleLandmarkRetriever());
    }
    if (snapshot.workflowType === WorkflowType.EXISTING_PROPERTY && snapshot.projectType === ProjectType.FENCE) {
      retrievers.push(createSeattleEcaRetriever());
    }
    // Unit 8 - a deck also needs no Building Outlines; the ECA layer is retrieved only so the report can
    // show the mapped context beside SDCI's (undecided) ECA permit condition.
    if (snapshot.workflowType === WorkflowType.EXISTING_PROPERTY && snapshot.projectType === ProjectType.DECK) {
      retrievers.push(createSeattleEcaRetriever());
    }
    // Unit 11 - an ADU is placed on the parcel (needs the existing buildings), screened for critical areas, and its
    // reduced small-lot side setback depends on frequent-transit-service-area membership.
    if (snapshot.workflowType === WorkflowType.EXISTING_PROPERTY && snapshot.projectType === ProjectType.ADU) {
      // An ADU inside or attached to the house is declared only: it needs the critical-area screen (density) but no building outlines or transit area.
      const declaredOnly = (snapshot.projectDetails as { aduType?: string }).aduType === "ATTACHED_TO_HOUSE";
      retrievers.push(...(declaredOnly ? [createSeattleEcaRetriever()] : [createSeattleBuildingOutlinesRetriever(), createSeattleEcaRetriever(), createSeattleFrequentTransitRetriever()]));
    }
    // The whole-property report reads the existing buildings (for lot coverage left) and the critical-area layer (for what is mapped on the property).
    if (snapshot.workflowType === WorkflowType.EXISTING_PROPERTY && snapshot.projectType === ProjectType.PROPERTY_POTENTIAL) {
      retrievers.push(createSeattleBuildingOutlinesRetriever(), createSeattleEcaRetriever(), createKingCountyPresentUseRetriever());
    }
    // A detached garage's separation from the principal structure is measured from Seattle's building outlines, like a shed's. It is screened for mapped critical
    // areas like every other project: until 2026-12-08 it was not, so a garage report said nothing about a mapped steep slope or wetland on the lot.
    if (snapshot.workflowType === WorkflowType.EXISTING_PROPERTY && snapshot.projectType === ProjectType.GARAGE) {
      retrievers.push(createSeattleBuildingOutlinesRetriever(), createSeattleEcaRetriever());
    }
    if (snapshot.workflowType === WorkflowType.EXISTING_PROPERTY && snapshot.projectType === ProjectType.SHED) {
      retrievers.push(createSeattleBuildingOutlinesRetriever());
      // Unit 6B - ECA screening (capability A) is shed-scoped for this unit's approved scope
      // (shed permit-requirement + lot-coverage), matching the same conditional the shed-only
      // Building Outlines retriever above already uses. Reusing this for garage/vacant-land is
      // real future value (research-findings.md notes every project type needs it) but is not
      // part of this unit's approved scope and is not added speculatively here.
      retrievers.push(createSeattleEcaRetriever());
    }
    const propertyContext = await withStageTiming("PROPERTY_INTELLIGENCE", job.id, () =>
      assemblePropertyContext(confirmedParcel, { retrievers })
    );

    const geometryFact = getFact<Polygon>(propertyContext, "parcel-geometry-available");
    const buildingFootprintsFact = getFact<RawBuildingFootprint[]>(propertyContext, "building-footprints-available");
    // Unit 6B - undefined for garage/vacant-land (retriever not attempted) and for a shed whose
    // fetch failed (SOURCE_ERROR) - both correctly resolve to zero ecaFindings below, never a
    // fabricated clean result. A genuine fetch success always carries one entry per queried
    // hazard category (never an empty array for a real shed evaluation).
    const environmentalConstraintsFact = getFact<CriticalAreaFinding[]>(propertyContext, "environmental-constraints");
    // A lookup that was made and failed is handed on as "did not answer" for every hazard, never as an empty (clean-looking) list.
    const ecaForEvaluation = environmentalConstraintsFact ? environmentalConstraintsFact.value ?? unansweredSeattleEcaFindings() : [];

    const zoningFact = getFact<ZoningFactValue>(propertyContext, "zoning");
    const landmarkFact = getFact<LandmarkFactValue>(propertyContext, "landmark-designation");
    // Fail closed: an unavailable zoning fact leaves no zone-specific conclusion (zoning/resolve.ts reports UNRESOLVED). Shed and garage add the
    // proposed footprint's own zoning below, once the footprint exists.
    const lotZoningInput = {
      lot: zoningFact?.availabilityState === AvailabilityState.AVAILABLE ? zoningFact.value : undefined,
      ...(landmarkFact?.availabilityState === AvailabilityState.AVAILABLE && landmarkFact.value ? { landmark: landmarkFact.value } : {}),
      // A lookup that failed is not "no landmark": every screening says it could not check.
      ...(landmarkFact && landmarkFact.availabilityState !== AvailabilityState.AVAILABLE ? { landmarkUnavailable: true } : {}),
    };
    const zoningContext: ZoningContext = buildZoningContext(lotZoningInput);

    // Unit 3, 2026-08-25: wires the existing recordIngestionResult contract into this already-
    // implemented authoritative retrieval path (property-intelligence/assemble.ts itself is NOT
    // modified - it stays pure/DB-free). Best-effort: a health-recording failure must never fail
    // report generation itself, and never turns a failed retrieval into a recorded success.
    try {
      // Maintenance correction (2026-09-15): UNAVAILABLE (a legitimate "no boundary for this
      // specific parcel" result - property-intelligence/types.ts's SourceRecordNotFoundError) is
      // treated as a healthy source interaction here, same as AVAILABLE - the source responded
      // correctly, it just has nothing for this one PIN. Only SOURCE_ERROR (a genuine transport/
      // validation/CRS failure) marks the source unhealthy. Never conflate one parcel's own
      // legitimate absence of data with the global source's health.
      if (geometryFact?.availabilityState === AvailabilityState.AVAILABLE || geometryFact?.availabilityState === AvailabilityState.UNAVAILABLE) {
        await recordIngestionResult(db, "king-county-parcel-polygon", { success: true });
      } else {
        await recordIngestionResult(db, "king-county-parcel-polygon", {
          success: false,
          reason: "King County parcel-polygon retrieval failed during report generation.",
        });
      }
    } catch (err) {
      logger.warn("DATA_SOURCE_HEALTH_RECORDING_FAILED", { sourceId: "king-county-parcel-polygon", error: err instanceof Error ? err.message : String(err) });
    }

    // Same best-effort health recording as above, only when the retriever was actually included
    // (shed only - see the conditional push above). A zero-footprint AVAILABLE result is a real
    // success, not a failure - only SOURCE_ERROR counts as unhealthy.
    if (buildingFootprintsFact) {
      try {
        if (buildingFootprintsFact.availabilityState === AvailabilityState.AVAILABLE) {
          await recordIngestionResult(db, "seattle-building-outlines", { success: true });
        } else {
          await recordIngestionResult(db, "seattle-building-outlines", {
            success: false,
            reason: "Seattle Building Outlines retrieval failed during report generation.",
          });
        }
      } catch (err) {
        logger.warn("DATA_SOURCE_HEALTH_RECORDING_FAILED", { sourceId: "seattle-building-outlines", error: err instanceof Error ? err.message : String(err) });
      }
    }

    // Unit 6B - same best-effort health recording, only when the retriever was actually included
    // (shed only). A genuine fetch success always carries findings for every queried hazard
    // category (never empty) - only SOURCE_ERROR counts as unhealthy.
    if (environmentalConstraintsFact) {
      try {
        // Available means the fact exists; it is healthy only if at least one hazard actually answered.
        if (environmentalConstraintsFact.availabilityState === AvailabilityState.AVAILABLE && (environmentalConstraintsFact.value ?? []).some((f) => !isUnansweredHazard(f))) {
          await recordIngestionResult(db, "seattle-eca", { success: true });
        } else {
          await recordIngestionResult(db, "seattle-eca", {
            success: false,
            reason: "Seattle ECA retrieval failed during report generation.",
          });
        }
      } catch (err) {
        logger.warn("DATA_SOURCE_HEALTH_RECORDING_FAILED", { sourceId: "seattle-eca", error: err instanceof Error ? err.message : String(err) });
      }
    }

    // Unit 11 Slice 1 - same best-effort health recording for the zoning and landmark sources (existing-property only).
    const frequentTransitFact = getFact<FrequentTransitFactValue>(propertyContext, "frequent-transit-service-area");
    for (const [fact, sourceId, label] of [
      [zoningFact, "seattle-zoning", "Seattle zoning"],
      [landmarkFact, "seattle-landmarks", "Seattle landmarks"],
      [frequentTransitFact, "seattle-frequent-transit", "Seattle frequent transit service area"],
    ] as const) {
      if (!fact) continue;
      try {
        // UNAVAILABLE (no zoning polygon for this one parcel) is a source response, not a source failure - but only
        // AVAILABLE/UNAVAILABLE count as healthy; SOURCE_ERROR does not.
        const healthy = fact.availabilityState === AvailabilityState.AVAILABLE || fact.availabilityState === AvailabilityState.UNAVAILABLE;
        await recordIngestionResult(db, sourceId, healthy ? { success: true } : { success: false, reason: `${label} retrieval failed during report generation.` });
      } catch (err) {
        logger.warn("DATA_SOURCE_HEALTH_RECORDING_FAILED", { sourceId, error: err instanceof Error ? err.message : String(err) });
      }
    }

    // Unit 5 - a new, sibling top-level branch on workflowType BEFORE the existing shed/garage
    // branch (Code Generation Part 1, Step 2/6) - never a third arm inside the EXISTING_PROPERTY
    // branch below.
    if (snapshot.workflowType === WorkflowType.VACANT_LAND) {
      await runVacantLandPipeline(db, job, snapshot, screeningRequest.id, geometryFact, deps);
      return;
    }

    // Whole-property report - a sibling branch: it has no project, placement or declared inputs, only the property.
    if (snapshot.projectType === ProjectType.PROPERTY_POTENTIAL) {
      await runPropertyPotentialPipeline(db, job, screeningRequest.id, snapshot.confirmedParcelId, propertyContext, geometryFact, buildingFootprintsFact, environmentalConstraintsFact, zoningContext, deps);
      return;
    }

    // Unit 7 - a sibling branch, never a third arm inside the shed/garage path below: a fence has no
    // footprint, placement, lot-line roles or setback geometry, only declared inputs.
    if (snapshot.projectType === ProjectType.FENCE) {
      await runFencePipeline(db, job, snapshot, screeningRequest.id, propertyContext, ecaForEvaluation, zoningContext, deps);
      return;
    }
    // Unit 8 - same sibling-branch discipline as fences: a deck is declared, not placed.
    if (snapshot.projectType === ProjectType.DECK) {
      await runDeckPipeline(db, job, snapshot, screeningRequest.id, propertyContext, zoningContext, deps);
      return;
    }
    // Unit 11 - a placed, measured sibling branch (like the shed's spatial path, but evaluated by evaluate-adu.ts).
    if (snapshot.projectType === ProjectType.ADU) {
      await runAduPipeline(db, job, snapshot, screeningRequest.id, propertyContext, geometryFact, buildingFootprintsFact, ecaForEvaluation, zoningContext, deps);
      return;
    }
    // From here on the request is a shed or garage (the vacant-land, fence, deck and ADU branches returned above).
    const accessoryDetails = snapshot.projectDetails as ShedProjectConfiguration | GarageProjectConfiguration;

    // Spatial Analysis (real PostGIS) - only when the parcel geometry was actually retrieved and
    // a lot-line role assignment was captured. BR-U2-9: never guesses roles.
    let spatialEvidenceQuality: EvidenceQuality | undefined;
    let distanceToRearLotLineFt: number | undefined;
    let distanceToSideLotLineFt: number | undefined;
    let distanceToFrontLotLineFt: number | undefined;
    // Captured (once, here, during real PostGIS computation) purely so ReportMap can display them
    // later without ever touching PostGIS again - a presentation of this immutable snapshot only.
    let boundaryPolygonWgs84: Awaited<ReturnType<typeof transformPolygonToWgs84>> | undefined;
    let footprintProjected: Polygon | undefined;
    let footprintWgs84: Awaited<ReturnType<typeof transformPolygonToWgs84>> | undefined;
    // Unit 4 - the parcel's own area, needed for LotCoverageFacts.rawParcelAreaSqFt regardless of
    // placement/lot-line-role-assignment status (unlike the setback distances below, which
    // specifically require a proposed footprint to measure against).
    let rawParcelAreaSqFt: number | undefined;
    // Building intelligence v1 (shed only) - populated below, once footprintProjected exists, from
    // the user's own primaryDwellingSelection re-validated against a fresh fetch. Left undefined
    // for every other case (no footprints, no selection, selection no longer present) - the
    // existing, unmodified DWELLING_SEPARATION evaluator already turns that into
    // REQUIRES_VERIFICATION, never a blocked report.
    let distanceToDwellingFt: number | undefined;
    // Carried into `evidence` below regardless of whether a PRIMARY_DWELLING was established, so
    // the report's own evidence can show what was fetched and what (if anything) the user
    // confirmed - geometry provenance and classification basis stay structurally distinct per
    // structure (existing-structures.ts).
    let existingStructuresForEvidence: ExistingStructure[] | undefined;
    // Unit 6B Capability C - the mapped existing-structure coverage fact (domain-entities.md §1b).
    // Only populated once real footprint evidence exists (buildingFootprintsAvailable below) -
    // absent (never a fabricated zero) when that evidence itself was never fetched/failed,
    // mirroring this pipeline's own established "no fact when genuinely unavailable" convention.
    let existingStructureCoverageFact: ExistingStructureCoverageFact | undefined;
    // Regression fix (2026-08-30): the raw fact above is SRID 2926 (authoritative/projected) -
    // useless to any browser map without a transform, and no transform was ever computed or
    // persisted, so ReviewPlacementMap/ReportMap had no display geometry for existing structures
    // at all (only the parcel boundary and proposed shed footprint got this treatment). Mirrors
    // boundaryPolygonWgs84/footprintWgs84's own established pattern exactly - computed once here,
    // via real PostGIS ST_Transform, and persisted as its own display evidence entry so the paid
    // report never needs to re-fetch Building Outlines to render what was actually evaluated.
    let existingStructuresWgs84Display: { outlineId: string; footprintWgs84: GeographicPoint[]; areaSqFt?: number; classification: string }[] | undefined;
    // Set only in the one case actually worth explaining to the user: a dwelling WAS selected
    // during configuration, but the fresh re-fetch at generation time no longer contains that
    // outlineId (BR: never guess a replacement - see classifyExistingStructures). Left undefined
    // for the ordinary "no selection was ever made" case, which needs no special explanation.
    let dwellingSelectionNotMatchedExplanation: string | undefined;
    // Maintenance correction (2026-09-15, RC-4) - the real, distinct reason distanceToDwellingFt
    // is unavailable, threaded into the DWELLING_SEPARATION finding instead of a generic
    // "not available." Deliberately independent of setbackEvidenceGapReason below - dwelling
    // separation no longer depends on lot-line roles at all (RC-1's footprint decoupling), so its
    // own remaining gap always has a genuinely different cause (no selection made, a stale
    // selection, or unavailable building-outline data).
    let dwellingEvidenceGapReason: string | undefined;
    // Maintenance correction (2026-09-15) - the real reason distanceTo{Rear,Side,Front}LotLineFt
    // are undefined when lot-line roles could not be resolved, threaded through to the
    // REQUIRES_VERIFICATION setback findings instead of being discarded (evaluate.ts's
    // evaluateRearSetback/evaluateSideFrontSetback). Never set for dwelling separation - that
    // fact no longer depends on lot-line roles at all (see computeSetbackDistances below).
    let setbackEvidenceGapReason: string | undefined;
    // The real, KNOWN PostGIS distance to every side-candidate edge, keyed by edgeRef - preserved
    // for evidence/citation transparency (see postgis-adapter.ts's SetbackDistances docstring).
    let sideEdgeDistancesFt: Record<string, number> | undefined;
    // Maintenance correction (2026-09-17, founder correction after reviewer escalation
    // 53f30444-b566-4197-b0dd-e2aff768fa65) - see postgis-adapter.ts's SetbackDistances docstring
    // and ProjectDetails' own docstring for the full explanation. unresolvedStreetFrontageDistancesFt/
    // streetFrontageHeuristics carry through unchanged; frontRoleEvidenceGapReason/
    // rearRoleEvidenceGapReason/sideRoleEvidenceGapReason are derived here, the same way
    // setbackEvidenceGapReason already is for the unrelated INSUFFICIENT-parcel-shape case.
    let unresolvedStreetFrontageDistancesFt: Record<string, number> | undefined;
    let streetFrontageHeuristics: ShedProjectDetails["streetFrontageHeuristics"];
    let frontRoleEvidenceGapReason: string | undefined;
    let rearRoleEvidenceGapReason: string | undefined;
    let sideRoleEvidenceGapReason: string | undefined;
    // Set when the placed footprint lies (partly) outside the parcel boundary: nothing position-dependent is then reported.
    let footprintOutsideParcelReason: string | undefined;

    if (geometryFact?.availabilityState === AvailabilityState.AVAILABLE && geometryFact.value) {
      rawParcelAreaSqFt = await computeParcelAreaSqFt(db, geometryFact.value);
    }

    if (geometryFact?.availabilityState === AvailabilityState.AVAILABLE && geometryFact.value && accessoryDetails.proposedPlacement && accessoryDetails.lotLineRoleAssignment) {
      spatialEvidenceQuality = geometryFact.provenance.evidenceQuality;
      const { distances, footprintProjected: computedFootprint } = await withStageTiming("SPATIAL_ANALYSIS", job.id, () =>
        computeSetbackDistances(
          db,
          geometryFact.value!,
          accessoryDetails.proposedPlacement!,
          { widthFt: accessoryDetails.widthFt, depthFt: accessoryDetails.depthFt },
          accessoryDetails.lotLineRoleAssignment!
        )
      );
      footprintProjected = computedFootprint;
      // A footprint that reaches over a lot line (or sits in the street) has a distance of 0 ft to it, which is a mis-placement and not a setback
      // result: no distance is reported for it, and the lot-line and dwelling findings say why they could not be evaluated.
      const insideFraction = computedFootprint ? await computeFootprintInsideFraction(db, geometryFact.value!, computedFootprint) : 1;
      footprintOutsideParcelReason =
        insideFraction < MIN_FOOTPRINT_INSIDE_FRACTION
          ? `about ${Math.round((1 - insideFraction) * 100)}% of the footprint you placed lies outside the property boundary shown, so its distances to the property lines and the house are not meaningful. Move it fully inside the parcel.`
          : undefined;
      if (!footprintOutsideParcelReason) {
        distanceToRearLotLineFt = distances.distanceToRearLotLineFt;
        distanceToSideLotLineFt = distances.distanceToSideLotLineFt;
        distanceToFrontLotLineFt = distances.distanceToFrontLotLineFt;
        sideEdgeDistancesFt = distances.sideEdgeDistancesFt;
        unresolvedStreetFrontageDistancesFt = distances.unresolvedStreetFrontageDistancesFt;
        streetFrontageHeuristics = distances.streetFrontageHeuristics;
      }
      if (footprintOutsideParcelReason) {
        setbackEvidenceGapReason = `The distances could not be evaluated: ${footprintOutsideParcelReason}`;
      } else if (accessoryDetails.lotLineRoleAssignment.status === LotLineRoleStatus.INSUFFICIENT) {
        setbackEvidenceGapReason = "The front, rear, and side property lines could not be confidently identified for this parcel's shape.";
      }

      const roleGapReasons = deriveStreetFrontageRoleGapReasons({
        multipleFrontageAnswer: accessoryDetails.lotLineRoleAssignment.multipleFrontageAnswer,
        rearAlsoFacesStreet: accessoryDetails.lotLineRoleAssignment.rearAlsoFacesStreet,
        hasUnresolvedStreetFrontage: Boolean(unresolvedStreetFrontageDistancesFt && Object.keys(unresolvedStreetFrontageDistancesFt).length > 0),
      });
      frontRoleEvidenceGapReason = roleGapReasons.frontRoleEvidenceGapReason;
      rearRoleEvidenceGapReason = roleGapReasons.rearRoleEvidenceGapReason;
      sideRoleEvidenceGapReason = roleGapReasons.sideRoleEvidenceGapReason;

      boundaryPolygonWgs84 = await transformPolygonToWgs84(db, geometryFact.value);
      if (footprintProjected) {
        footprintWgs84 = await transformPolygonToWgs84(db, footprintProjected);
      }
    }

    // Regulatory Rules Engine - ACTIVE-only, evidence-quality-gated (BR-U2-10). Unit 5: also
    // requires applicableWorkflowType = 'EXISTING_PROPERTY' - a structurally separate query from
    // the VACANT_LAND path's own query (runVacantLandPipeline below), never an OR that could
    // accidentally cross-match (NFR-U5-6/-7).
    const activeRuleRows = await db
      .select()
      .from(regulatoryRules)
      .where(
        and(
          eq(regulatoryRules.lifecycleState, LifecycleState.ACTIVE),
          eq(regulatoryRules.applicableWorkflowType, "EXISTING_PROPERTY"),
          eq(regulatoryRules.applicableProjectType, snapshot.projectType)
        )
      );
    const activePolicyRows = await db.select().from(inferencePolicies).where(eq(inferencePolicies.lifecycleState, LifecycleState.ACTIVE));

    // Citywide zoning coverage - a structure is regulated by the zone it stands in. When the lot has more than one zoning designation the
    // proposed footprint's own zoning is read (a second, small query against the same layer); with a single designation the footprint is in it.
    // A failed footprint lookup is not a failed report: the claims that depend on the structure's zone then fall back to the lot's zones and, if
    // those differ, are reported as needing verification.
    let footprintZoningFact: ZoningFactValue | undefined;
    let footprintZoningError: string | undefined;
    if (footprintProjected && !footprintOutsideParcelReason && zoningContext.lotZones.length > 1) {
      try {
        footprintZoningFact = await withStageTiming("PROPERTY_INTELLIGENCE", job.id, () => queryZoningForPolygon(footprintProjected!, 8000, "PROJECT_FOOTPRINT"));
      } catch (error) {
        footprintZoningError = "Seattle's zoning data could not be read for the proposed footprint";
        logger.warn("SOURCE_FAILURE", { reportGenerationJobId: job.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    // Commercial zones (SMC 23.47A.014): setbacks exist only where a residential zone abuts the lot or is across an alley from it, so the zoning within a
    // short distance of the lot is read. A failed read is UNKNOWN, never "no neighbor".
    let neighborsFact: ZoningFactValue | undefined;
    let neighborsError: string | undefined;
    const lotIsCommercial = zoningContext.lotZones.some((z) => z.designation.family === "NC" || z.designation.family === "C");
    if (lotIsCommercial && geometryFact?.availabilityState === AvailabilityState.AVAILABLE && geometryFact.value) {
      try {
        const buffered = await bufferPolygon(db, geometryFact.value, ADJACENCY_BUFFER_FT);
        neighborsFact = await withStageTiming("PROPERTY_INTELLIGENCE", job.id, () => queryZoningForPolygon(buffered, 8000, "PARCEL"));
        if (neighborsFact.coveredFraction < MIN_COVERED_FRACTION) {
          neighborsFact = undefined;
          neighborsError = "Seattle's zoning data did not cover all of the area next to the property";
        }
      } catch (error) {
        neighborsError = "Seattle's zoning data near the property could not be read";
        logger.warn("SOURCE_FAILURE", { reportGenerationJobId: job.id, error: error instanceof Error ? error.message : String(error) });
      }
    } else if (lotIsCommercial) {
      neighborsError = "the property boundary was not available to check the zoning next to it";
    }
    const accessoryZoningContext = buildZoningContext({
      ...lotZoningInput,
      ...(footprintZoningFact ? { footprint: footprintZoningFact } : {}),
      ...(footprintZoningError ? { footprintError: footprintZoningError } : {}),
      ...(neighborsFact ? { neighbors: neighborsFact } : {}),
      ...(neighborsError ? { neighborsError } : {}),
    });
    const activeRules = withExtraRules(activeRuleRows, snapshot.projectType, deps);
    const accessoryResolution = resolveApplicableRules({ zoning: accessoryZoningContext, candidateRules: activeRules });
    const ruleTypeOfRow = (r: RegulatoryRule): string | undefined => (r.ruleSpecification as { ruleType?: string }).ruleType;
    const mfHeightRule = accessoryResolution.rules.find((r) => ruleTypeOfRow(r) === "MF_ACC_HEIGHT");
    const mfSetbacksActive = accessoryResolution.rules.some((r) => ruleTypeOfRow(r) === "MF_ACC_SETBACKS");
    // Where the structure stands along the front-to-rear axis (multifamily accessory placement, SMC 23.45.518.H.1.a-b). Skipped unless that rule is in play.
    const rearAxisPositions = async (dwelling?: Polygon) => {
      const roles = accessoryDetails.lotLineRoleAssignment;
      if (!mfSetbacksActive || !footprintProjected || footprintOutsideParcelReason || !geometryFact?.value || roles?.status !== LotLineRoleStatus.ASSIGNED || !roles.rearEdgeRef) return undefined;
      return computeRearAxisPositions(db, geometryFact.value, roles.rearEdgeRef, footprintProjected, dwelling);
    };
    const abutsFields =
      accessoryZoningContext.adjacentResidential
        ? { abutsResidentialZone: accessoryZoningContext.adjacentResidential.status, adjacentResidentialZones: accessoryZoningContext.adjacentResidential.zones }
        : {};
    const deriveRequiredSetback = (ctx: Parameters<typeof deriveIsInRequiredSetback>[0]) =>
      mfHeightRule
        ? deriveIsInRequiredSetbackMf(
            { ...ctx, alleyAdjacent: accessoryDetails.alleyAdjacent },
            (mfHeightRule.ruleSpecification as unknown as MfAccessoryHeightSpec).required,
            (mfHeightRule.ruleSpecification as unknown as MfAccessoryHeightSpec).mappingToleranceFt ?? 0
          )
        : deriveIsInRequiredSetback(ctx);

    // Unit 4 - project-type-dispatched (BR-U4-2). Shed's branch is byte-for-byte the prior
    // behavior; garage additionally assembles LotCoverageFacts server-side (BR-U4-8 - never from
    // client-asserted numbers).
    let project: ProjectDetails;
    let lotCoverageFacts: LotCoverageFacts | undefined;
    let shedLotCoverageFacts: Omit<ShedLotCoverageFacts, "allowanceFacts"> | undefined;

    // The principal structure and the distance to it (shed and garage alike). Re-validates the user's stored selection against THIS fetch's own outlineIds - a
    // selection that no longer matches anything resolves to "not established", never a guess - and measures with PostGIS from the placed footprint. Sets the
    // outer evidence variables; the real reason a distance is unavailable is always derived from the actual preconditions.
    const establishDwelling = async (selection: PrimaryDwellingSelectionInput | undefined) => {
      let primaryDwellingFound = false;
      let primaryDwellingFootprint: Polygon | undefined;
      let primaryDwellingSelectionStatus: "SELECTED" | undefined;
      let structures: ExistingStructure[] | undefined;
      const buildingFootprintsAvailable = Boolean(buildingFootprintsFact?.availabilityState === AvailabilityState.AVAILABLE && buildingFootprintsFact.value && footprintProjected);
      if (buildingFootprintsAvailable) {
        structures = classifyExistingStructures(buildingFootprintsFact!.value!, buildingFootprintsFact!.provenance, selection);
        existingStructuresForEvidence = structures;
        existingStructuresWgs84Display = await Promise.all(
          structures.map(async (st) => ({
            outlineId: st.outlineId,
            footprintWgs84: await transformPolygonToWgs84(db, st.footprint),
            areaSqFt: st.areaSqFt,
            classification: st.classification,
          }))
        );
        const primaryDwelling = findPrimaryDwelling(structures);
        primaryDwellingFound = Boolean(primaryDwelling);
        primaryDwellingFootprint = primaryDwelling?.footprint;
        primaryDwellingSelectionStatus = selection?.status === "SELECTED" ? "SELECTED" : undefined;
        if (primaryDwelling && !footprintOutsideParcelReason) {
          distanceToDwellingFt = await withStageTiming("SPATIAL_ANALYSIS", job.id, () => computeDistanceToDwelling(db, footprintProjected!, primaryDwelling.footprint));
        }
      }
      const dwellingGapCase = selectDwellingSeparationEvidenceGapCase({ buildingFootprintsAvailable, footprintProjected: Boolean(footprintProjected), primaryDwellingFound, primaryDwellingSelectionStatus });
      dwellingEvidenceGapReason = deriveDwellingSeparationEvidenceGapReason({ case: dwellingGapCase });
      if (footprintOutsideParcelReason && distanceToDwellingFt === undefined) dwellingEvidenceGapReason = `The distance could not be evaluated: ${footprintOutsideParcelReason}`;
      // A selected building that is no longer among this fresh fetch's footprints is explained in the report (the same text as the separation finding's own reason).
      if (dwellingGapCase === "SELECTION_NOT_MATCHED") dwellingSelectionNotMatchedExplanation = dwellingEvidenceGapReason;
      return { structures, primaryDwellingFootprint, primaryDwellingFound, primaryDwellingSelectionStatus };
    };

    if (snapshot.projectType === ProjectType.GARAGE) {
      const garageDetails = accessoryDetails as GarageProjectConfiguration;
      const garageDwelling = await establishDwelling(garageDetails.primaryDwellingSelection);
      // Same bounded-band derivation the shed uses: needed for the location-sensitive accessory height limit (12 ft in a required setback, 32 ft outside).
      const garageRearAxis = await rearAxisPositions(garageDwelling.primaryDwellingFootprint);
      // A garage wholly behind the house cannot stand between the house and a side lot line (SMC 23.45.518.H.1.a); anything else leaves that undetermined.
      const garageBesideDwelling: "NOT_BESIDE" | "UNKNOWN" =
        garageRearAxis?.dwellingNearestFt !== undefined && garageRearAxis.structureFarthestFt < garageRearAxis.dwellingNearestFt ? "NOT_BESIDE" : "UNKNOWN";
      const garageRequiredSetback = deriveRequiredSetback({
        distanceToFrontLotLineFt,
        distanceToRearLotLineFt,
        distanceToSideLotLineFt,
        frontRoleEvidenceGapReason,
        rearRoleEvidenceGapReason,
        sideRoleEvidenceGapReason,
      });
      project = {
        projectType: "garage",
        isInRequiredSetback: garageRequiredSetback.isInRequiredSetback,
        requiredSetbackEvidenceGapReasons: garageRequiredSetback.requiredSetbackEvidenceGapReasons,
        ...(rawParcelAreaSqFt !== undefined ? { parcelAreaSqFt: rawParcelAreaSqFt } : {}),
        ...(garageRearAxis ? { farthestFromRearLotLineFt: garageRearAxis.structureFarthestFt } : {}),
        besideDwelling: garageBesideDwelling,
        ...abutsFields,
        distanceToDwellingFt,
        dwellingSeparationEvidenceGapReason: dwellingEvidenceGapReason,
        ...(garageDetails.drivewayOrAisleBetween !== undefined ? { drivewayOrAisleBetween: garageDetails.drivewayOrAisleBetween } : {}),
        widthFt: garageDetails.widthFt,
        depthFt: garageDetails.depthFt,
        heightFt: garageDetails.heightFt,
        alleyAdjacent: garageDetails.alleyAdjacent,
        distanceToRearLotLineFt,
        distanceToSideLotLineFt,
        distanceToFrontLotLineFt,
        spatialEvidenceQuality,
        setbackEvidenceGapReason,
        sideEdgeDistancesFt,
        unresolvedStreetFrontageDistancesFt,
        streetFrontageHeuristics,
        frontRoleEvidenceGapReason,
        rearRoleEvidenceGapReason,
        sideRoleEvidenceGapReason,
      };
      // rawParcelAreaSqFt is only undefined when the parcel geometry itself came back
      // AvailabilityState.INSUFFICIENT (AVAILABLE/UNAVAILABLE/SOURCE_ERROR are all handled above -
      // the latter two already short-circuit to DEFERRED before this code runs). Leaving
      // lotCoverageFacts undefined here is correct and safe: evaluateLotCoverage already treats a
      // missing LotCoverageFacts as REQUIRES_VERIFICATION, never a thrown error.
      if (rawParcelAreaSqFt !== undefined) {
        lotCoverageFacts = buildLotCoverageFacts(rawParcelAreaSqFt, garageDetails);
      }
    } else {
      // Building intelligence v1 - only attempted once the shed's own footprint was actually
      // established (footprintProjected), mirroring the same gating the setback distances above
      // already use. classifyExistingStructures re-validates the user's stored selection against
      // THIS fetch's own outlineIds - a selection that no longer matches anything returned resolves
      // every footprint to UNKNOWN, never a guess.
      const shedDetails = accessoryDetails as ShedProjectConfiguration;
      const shedDwelling = await establishDwelling(shedDetails.primaryDwellingSelection);
      const { primaryDwellingFootprint } = shedDwelling;
      if (shedDwelling.structures) {
        // Unit 6B Capability C - reuses these SAME already-classified footprints (never a second fetch, domain-entities.md §1b's explicit instruction).
        // Independent of primary-dwelling classification - every mapped footprint on the parcel counts toward coverage, not just the dwelling.
        const coverage = await withStageTiming("SPATIAL_ANALYSIS", job.id, () =>
          computeExistingStructureCoverageSqFt(
            db,
            geometryFact!.value!,
            shedDwelling.structures!.map((st) => st.footprint)
          )
        );
        existingStructureCoverageFact = buildExistingStructureCoverageFact(coverage);
      }

      // Unit 6B Capability C - only assembled once real coverage evidence exists (never a
      // fabricated 0 when it doesn't - evaluateProject safely treats an absent
      // shedLotCoverageFacts as "not yet computable," never throwing). allowanceFacts is
      // deliberately excluded - evaluateShedLotCoverage computes it internally as a pure
      // derivation of ecaAdjustment/parcelAreaSqFt (domain-entities.md §3c's own Flow 4).
      if (existingStructureCoverageFact && rawParcelAreaSqFt !== undefined) {
        shedLotCoverageFacts = {
          parcelAreaSqFt: rawParcelAreaSqFt,
          existingMappedCoverageSqFt: existingStructureCoverageFact.mappedFootprintAreaSqFt,
          proposedShedFootprintSqFt: accessoryDetails.widthFt * accessoryDetails.depthFt,
          // BR-U6B-12/Flow 5 - the SAME single environmental-constraints fact P6 already reads,
          // never a second ECA fetch or interpretation.
          ecaAdjustment: evaluateEcaLotAreaAdjustment(ecaForEvaluation),
        };
      }

      // Unit 6B Capability B - the bounded-band isInRequiredSetback derivation (founder-approved
      // 2026-09-23, see deriveIsInRequiredSetback's own docstring for full citations). Computed
      // from the exact same role/distance facts gathered above for the existing setback findings -
      // no new fetch, no new geometry engine.
      const shedDetailsForPermit = accessoryDetails as ShedProjectConfiguration;
      // A shed wholly behind the house (its farthest point nearer the rear lot line than the house's nearest) cannot stand between the house and a
      // side lot line (SMC 23.45.518.H.1.a); anything else leaves that undetermined here rather than guessed.
      const shedRearAxis = await rearAxisPositions(primaryDwellingFootprint);
      const besideDwelling: "NOT_BESIDE" | "UNKNOWN" =
        shedRearAxis?.dwellingNearestFt !== undefined && shedRearAxis.structureFarthestFt < shedRearAxis.dwellingNearestFt ? "NOT_BESIDE" : "UNKNOWN";
      const requiredSetback = deriveRequiredSetback({
        distanceToFrontLotLineFt,
        distanceToRearLotLineFt,
        distanceToSideLotLineFt,
        frontRoleEvidenceGapReason,
        rearRoleEvidenceGapReason,
        sideRoleEvidenceGapReason,
      });

      project = {
        projectType: "shed",
        widthFt: accessoryDetails.widthFt,
        depthFt: accessoryDetails.depthFt,
        heightFt: accessoryDetails.heightFt,
        alleyAdjacent: accessoryDetails.alleyAdjacent,
        distanceToRearLotLineFt,
        distanceToSideLotLineFt,
        distanceToFrontLotLineFt,
        distanceToDwellingFt,
        spatialEvidenceQuality,
        setbackEvidenceGapReason,
        sideEdgeDistancesFt,
        unresolvedStreetFrontageDistancesFt,
        streetFrontageHeuristics,
        frontRoleEvidenceGapReason,
        rearRoleEvidenceGapReason,
        sideRoleEvidenceGapReason,
        dwellingSeparationEvidenceGapReason: dwellingEvidenceGapReason,
        // Unit 6B Capability B - straight passthrough from the already-validated intake schema
        // (ShedProjectConfigurationSchema already covers every one of these fields).
        foundationType: shedDetailsForPermit.foundationType,
        attachment: shedDetailsForPermit.attachment,
        intendedUse: shedDetailsForPermit.intendedUse,
        roofOverhang: shedDetailsForPermit.roofOverhang,
        structuralSpanInfo: shedDetailsForPermit.structuralSpanInfo,
        utilityIntent: shedDetailsForPermit.utilityIntent,
        isInRequiredSetback: requiredSetback.isInRequiredSetback,
        requiredSetbackEvidenceGapReasons: requiredSetback.requiredSetbackEvidenceGapReasons,
        ...(rawParcelAreaSqFt !== undefined ? { parcelAreaSqFt: rawParcelAreaSqFt } : {}),
        ...(shedRearAxis ? { farthestFromRearLotLineFt: shedRearAxis.structureFarthestFt } : {}),
        besideDwelling,
        ...abutsFields,
      };
    }

    const outcome = await withStageTiming("RULES_ENGINE", job.id, async () =>
      evaluateProject({
        propertyContext,
        project,
        candidateActiveRules: activeRules,
        ecaFindings: ecaForEvaluation,
        candidateActiveInferencePolicies: rowsToInferencePolicies(activePolicyRows),
        lotCoverageFacts,
        shedLotCoverageFacts,
        zoningContext: accessoryZoningContext,
      })
    );

    if (outcome.status === EvaluationStatus.DEFERRED) {
      await markJobFailed(db, job.id, outcome.deferralReason ?? "Evaluation deferred.");
      return;
    }

    // Regression diagnostics (2026-08-30, expanded per founder follow-up) - the exact fields the
    // founder asked to see for one job when "why did findings come back empty" can't be answered
    // from the artifact alone (e.g. ACTIVE rule coverage vanishing from the DB, or a rule/zone
    // combination the founder didn't expect, is invisible to the artifact itself, which only ever
    // sees whatever candidateActiveRules it was handed). Counts, ids, subjects, and rule-type/zone
    // labels only - no address, no PIN, no citation text, no evidence payloads, no findings'
    // supportingEvidence/explanationBasis prose.
    //
    // rulesEligible equals rulesLoaded today because evaluateProject applies NO further zone-based
    // filtering of its own (confirmed by reading evaluate.ts - only lifecycleState is re-checked
    // there; a rule's applicableZone is descriptive metadata on the row, never compared against
    // anything). Property Intelligence also does not currently retrieve any independent "parcel
    // zone" fact for the shed/garage path at all - eligibleRuleZones below is the zone(s) the
    // LOADED RULES themselves declare, not a zone Property Intelligence produced (there is none to
    // compare it against) - logged honestly as what actually exists, not a fabricated match/mismatch
    // check against a fact this pipeline never fetches.
    if (snapshot.projectType === ProjectType.SHED) {
      const shedProject = project as ShedProjectDetails;
      const shedDetails = accessoryDetails as ShedProjectConfiguration;
      logger.info("SHED_REPORT_DIAGNOSTICS", {
        reportGenerationJobId: job.id,
        workflowType: snapshot.workflowType,
        projectType: snapshot.projectType,
        rulesLoaded: activeRuleRows.length,
        rulesEligible: activeRuleRows.length,
        eligibleRuleSubjects: activeRuleRows.map((r) => r.subject).join(" | "),
        eligibleRuleTypes: activeRuleRows.map((r) => (r.ruleSpecification as Record<string, unknown> | null)?.["ruleType"]).join(","),
        eligibleRuleZones: [...new Set(activeRuleRows.map((r) => r.applicableZone))].join(","),
        widthFt: shedProject.widthFt,
        depthFt: shedProject.depthFt,
        heightFt: shedProject.heightFt,
        alleyAdjacent: shedProject.alleyAdjacent,
        distanceToRearLotLineFt: shedProject.distanceToRearLotLineFt,
        distanceToFrontLotLineFt: shedProject.distanceToFrontLotLineFt,
        distanceToSideLotLineFt: shedProject.distanceToSideLotLineFt,
        distanceToDwellingFt: shedProject.distanceToDwellingFt,
        findingsProduced: outcome.findings.length,
        findingSubjectsAndClassifications: outcome.findings.map((f) => `${f.subject}:${f.classification}`).join(" | "),
        buildingOutlinesReturned: buildingFootprintsFact?.value?.length ?? 0,
        primaryDwellingSelectionPresent: shedDetails.primaryDwellingSelection?.status === "SELECTED",
        // "selected outline ID matched fresh source data" - i.e. the outlineId the user picked
        // during configuration was actually present in THIS generation's fresh re-fetch.
        primaryDwellingSelectionMatchedFreshData: Boolean(existingStructuresForEvidence && findPrimaryDwelling(existingStructuresForEvidence)),
        primaryDwellingEstablished: Boolean(existingStructuresForEvidence && findPrimaryDwelling(existingStructuresForEvidence)),
        distanceToDwellingFtComputed: distanceToDwellingFt !== undefined,
      });
    }

    // Unit 6B Capability B - accessoryHeightLimitFinding (P2b) is an ordinary Finding (domain-
    // entities.md §3a note: "a separate, ordinary, location-sensitive zoning Finding, never nested
    // inside PermitRequirementFinding"), so it is folded into the same findings array every other
    // setback/dwelling-separation finding already flows through - no new rendering path needed, it
    // renders via ReportView's existing generic Findings/Requires-Verification lists exactly like
    // those. `outcome.permitRequirement` (the buildingPermit/reviewPath aggregate) is deliberately
    // NEVER folded in here - it reaches the persisted artifact only via the `evidence` entry below,
    // never via `findings`, so it structurally cannot reach Report Explanation's LLM input (which
    // reads only `findings`) - the LLM cannot narrate, reinterpret, or override buildingPermit/
    // reviewPath by construction, not by a runtime guard.
    const findingsToPersist = assembleFindingsToPersist(outcome);

    // Report Explanation (AI, optional) - never fails the job on unavailability (BR-U2-8).
    const findingsForExplanation = selectFindingsForExplanation(findingsToPersist);
    const explanationResult = await explainWithDurableRefs(deps, job.id, findingsForExplanation, findingsToPersist);

    // Evidence & Report Artifact - immutable, generates the first access credential. `value` is
    // included (not just provenance) so ReportMap can present this snapshot's actual geometry
    // without ever re-querying King County or rerunning PostGIS (BR-U2-6/RGD-2's "presentation
    // of the immutable snapshot only" requirement). Map-display (WGS84) entries are synthetic -
    // computed once above via PostGIS, never recomputed at view time.
    const evidence = [
      ...propertyContext.facts.map((f) => ({ factType: f.factType, value: f.value, provenance: f.provenance as unknown as Record<string, unknown> })),
      ...(boundaryPolygonWgs84 ? [{ factType: "parcel-boundary-wgs84-display", value: boundaryPolygonWgs84, provenance: {} }] : []),
      ...(footprintWgs84 ? [{ factType: "proposed-footprint-wgs84-display", value: footprintWgs84, provenance: {} }] : []),
      // Building intelligence v1 - the classified existing-structure list (geometry provenance and
      // classification basis stay distinct per structure, never conflated - see
      // property-intelligence/existing-structures.ts). Omitted entirely when the retriever wasn't
      // even attempted (garage/vacant-land) or footprintProjected was never established.
      ...(existingStructuresForEvidence ? [{ factType: "existing-structures-classified", value: existingStructuresForEvidence, provenance: {} }] : []),
      // Regression fix (2026-08-30) - the display-ready WGS84 counterpart, see the declaration
      // comment above. This is what ReviewPlacementMap/ReportMap actually render; the codebase's
      // "no independent re-fetch/reconstruction of evaluated geometry" invariant depends on this
      // entry existing.
      ...(existingStructuresWgs84Display ? [{ factType: "existing-structures-wgs84-display", value: existingStructuresWgs84Display, provenance: {} }] : []),
      ...(dwellingSelectionNotMatchedExplanation
        ? [{ factType: "dwelling-selection-outcome", value: { outcome: "SELECTION_NOT_MATCHED", explanation: dwellingSelectionNotMatchedExplanation }, provenance: {} }]
        : []),
      // Unit 4 (BR-U4-5) - persisted at generation time, part of this immutable snapshot, never
      // recomputed at report-view time (ACTIVE rule state could change later). Empty for shed
      // today. Report rendering must consume this to show NoActiveRuleCoverageNotice per
      // constraint type rather than presenting an empty findings array as a clean screening
      // result.
      { factType: "uncovered-constraint-types", value: outcome.uncoveredConstraintTypes, provenance: {} },
      // Citywide zoning coverage - which zoning designations this screening applied and which rules and claims it settled, persisted with the
      // immutable snapshot so the report and an audit can show exactly what was applied.
      ...(outcome.zoningApplied ? [{ factType: "zoning-resolution", value: outcome.zoningApplied, provenance: {} }] : []),
      ...(footprintZoningFact ? [{ factType: "zoning-project-footprint", value: footprintZoningFact, provenance: {} }] : []),
      ...(neighborsFact ? [{ factType: "zoning-adjacent", value: neighborsFact, provenance: {} }] : []),
      // Unit 6B Capability B - the PermitRequirementFinding aggregate (buildingPermit/reviewPath),
      // present only once evaluateProject's own ACTIVE-gate (allRuleTypesActive against every
      // constituent ShedPermitRuleType row) is satisfied - dormant in production today (all 19
      // rows TRIAGED). Matches this pipeline's established convention for a structured, non-
      // Finding aggregate result (same pattern as uncovered-constraint-types above).
      ...(permitRequirementEvidenceEntry(outcome) ? [permitRequirementEvidenceEntry(outcome)!] : []),
      // Unit 6B Capability C - a descriptive Property Intelligence fact (domain-entities.md §1b),
      // present whenever real footprint evidence exists, independent of the lot-coverage rules'
      // own ACTIVE status - never a regulatory conclusion itself (property-intelligence/types.ts's
      // "never assigns a regulatory classification" boundary).
      ...(existingStructureCoverageFact ? [existingStructureCoverageEvidenceEntry(existingStructureCoverageFact)] : []),
      // The regulatory conclusion itself - present only once evaluateProject's own ACTIVE-gate
      // (every SHED_LOT_COVERAGE_CONSTITUENT_RULE_TYPES row) is satisfied.
      ...(shedLotCoverageEvidenceEntry(outcome) ? [shedLotCoverageEvidenceEntry(outcome)!] : []),
    ];

    const { artifact } = await withStageTiming("ARTIFACT_PERSISTENCE", job.id, () =>
      createEvidenceReportArtifact(db, {
        screeningRequestId: screeningRequest.id,
        reportGenerationJobId: job.id,
        findings: findingsToPersist,
        evidence,
        explanation: explanationResult.outcome === "AVAILABLE" ? explanationResult.explanation : undefined,
        // The rules that actually governed this report (zone-resolved), not every ACTIVE row for the project type.
        ruleVersionsUsed: outcome.zoningApplied ? outcome.zoningApplied.appliedRules.map((r) => r.id) : activeRuleRows.map((r) => r.id),
        dataRetrievalTimestamps: Object.fromEntries(propertyContext.facts.map((f) => [f.factType, f.provenance.retrievalTimestamp])),
      })
    );

    await markJobComplete(db, job.id, artifact.id);
    logger.info("JOB_COMPLETE", { reportGenerationJobId: job.id, evidenceReportArtifactId: artifact.id });
  } catch (err) {
    // A wrapped query error names only the query; keep what actually went wrong, so a failure can be diagnosed afterwards.
    const underlying = describeUnderlyingError(err);
    const reason = `${err instanceof Error ? err.message : "Unknown pipeline error."}${underlying ? ` (cause: ${underlying})` : ""}`;
    logger.error("JOB_FAILED", { reportGenerationJobId: job.id, reason, ...(underlying ? { cause: underlying } : {}) });
    await markJobFailed(db, job.id, reason);
  }
}

/**
 * Checkout sells a fence, deck or ADU screening only when the property's zoning can be read. If it cannot be read now (it failed after payment, or the parcel
 * boundary it depends on could not be read), nothing zone-specific could be screened: the job fails, so a paid order is refunded, rather than delivering - and
 * keeping payment for - a report that checked almost nothing (founder decision, 2026-12-10).
 */
/** The share of the property that must be covered by a recognized zone for a fence, deck or ADU screening to go ahead; below it almost nothing zone-specific could be screened (a judgment margin, conservative: the customer is refunded, never shown a report on a minority of the lot). */
export const MIN_RECOGNIZED_ZONING_FRACTION = 0.5;

export function requireReadableZoning(zoningContext: ZoningContext, propertyContext: Awaited<ReturnType<typeof assemblePropertyContext>>, what: string): void {
  const reason = (why: string) => new Error(`${why} while the ${what} screening was being prepared, so almost nothing could be screened.`);
  if (!zoningContext.available) throw reason("Seattle's zoning data could not be read");
  // A response with no usable designation (blank or unrecognized zone attributes) is not a reading of the zoning either.
  if (zoningContext.lotZones.length === 0 || zoningContext.lotZones.every((z) => z.designation.family === ZoneFamily.UNKNOWN)) throw reason("Seattle's zoning data carried no usable zone designation for the property");
  const recognized = zoningContext.lotZones.filter((z) => z.designation.family !== ZoneFamily.UNKNOWN).reduce((sum, z) => sum + z.fraction, 0);
  if (recognized < MIN_RECOGNIZED_ZONING_FRACTION) throw reason("Seattle's zoning data covered less than half of the property with a recognized zone");
  const boundary = getFact<Polygon>(propertyContext, "parcel-geometry-available");
  if (boundary?.availabilityState !== AvailabilityState.AVAILABLE) throw reason("The parcel boundary could not be read");
}

/**
 * Unit 7 (Fences) - Workflow F-1. Called from within `runReportGenerationPipeline`'s own try/catch.
 * Evaluates the declared fence configuration against the ACTIVE `fence` rules (a structurally
 * separate query, never an OR across project types), persists ordinary findings plus the
 * fence-specific evidence entries, and asks Report Explanation to narrate the findings only.
 * No spatial analysis, no PostGIS, no Building Outlines.
 */
async function runFencePipeline(
  db: Db,
  job: ReportGenerationJobRow,
  snapshot: ExistingPropertyScreeningRequestSnapshot,
  screeningRequestId: string,
  propertyContext: Awaited<ReturnType<typeof assemblePropertyContext>>,
  ecaFindings: CriticalAreaFinding[],
  zoningContext: ZoningContext,
  deps: PipelineDependencies
): Promise<void> {
  requireReadableZoning(zoningContext, propertyContext, "fence");
  const project: FenceProjectDetails = { projectType: "fence", ...(snapshot.projectDetails as FenceProjectConfiguration) };

  const activeRuleRows = await db
    .select()
    .from(regulatoryRules)
    .where(and(eq(regulatoryRules.lifecycleState, LifecycleState.ACTIVE), eq(regulatoryRules.applicableWorkflowType, "EXISTING_PROPERTY"), eq(regulatoryRules.applicableProjectType, ProjectType.FENCE)));

  const outcome = await withStageTiming("RULES_ENGINE", job.id, async () =>
    evaluateFence({ project, candidateActiveRules: withExtraRules(activeRuleRows, ProjectType.FENCE, deps), ecaFindings, zoningContext })
  );

  const explanationResult = await explainWithDurableRefs(deps, job.id, outcome.findings, outcome.findings);

  const evidence = [
    ...propertyContext.facts.map((f) => ({ factType: f.factType, value: f.value, provenance: f.provenance as unknown as Record<string, unknown> })),
    ...assembleFenceEvidence(outcome),
  ];

  const { artifact } = await withStageTiming("ARTIFACT_PERSISTENCE", job.id, () =>
    createEvidenceReportArtifact(db, {
      screeningRequestId,
      reportGenerationJobId: job.id,
      findings: outcome.findings,
      evidence,
      explanation: explanationResult.outcome === "AVAILABLE" ? explanationResult.explanation : undefined,
      ruleVersionsUsed: outcome.zoningApplied ? outcome.zoningApplied.appliedRules.map((r) => r.id) : activeRuleRows.map((r) => r.id),
      dataRetrievalTimestamps: Object.fromEntries(propertyContext.facts.map((f) => [f.factType, f.provenance.retrievalTimestamp])),
    })
  );

  await markJobComplete(db, job.id, artifact.id);
  logger.info("JOB_COMPLETE", { reportGenerationJobId: job.id, evidenceReportArtifactId: artifact.id });
}

/**
 * Unit 8 (Decks) - Workflow D-1, mirroring runFencePipeline: evaluates the declared deck configuration
 * against the ACTIVE `deck` rules (a structurally separate query), persists ordinary findings plus the
 * deck-specific evidence entries, and asks Report Explanation to narrate the findings only. No spatial
 * analysis, no PostGIS, no Building Outlines.
 */
async function runDeckPipeline(
  db: Db,
  job: ReportGenerationJobRow,
  snapshot: ExistingPropertyScreeningRequestSnapshot,
  screeningRequestId: string,
  propertyContext: Awaited<ReturnType<typeof assemblePropertyContext>>,
  zoningContext: ZoningContext,
  deps: PipelineDependencies
): Promise<void> {
  requireReadableZoning(zoningContext, propertyContext, "deck");
  const project: DeckProjectDetails = { projectType: "deck", ...(snapshot.projectDetails as DeckProjectConfiguration) };

  const activeRuleRows = await db
    .select()
    .from(regulatoryRules)
    .where(and(eq(regulatoryRules.lifecycleState, LifecycleState.ACTIVE), eq(regulatoryRules.applicableWorkflowType, "EXISTING_PROPERTY"), eq(regulatoryRules.applicableProjectType, ProjectType.DECK)));

  const outcome = await withStageTiming("RULES_ENGINE", job.id, async () => evaluateDeck({ project, candidateActiveRules: withExtraRules(activeRuleRows, ProjectType.DECK, deps), zoningContext }));

  const explanationResult = await explainWithDurableRefs(deps, job.id, outcome.findings, outcome.findings);

  const evidence = [
    ...propertyContext.facts.map((f) => ({ factType: f.factType, value: f.value, provenance: f.provenance as unknown as Record<string, unknown> })),
    ...assembleDeckEvidence(outcome),
  ];

  const { artifact } = await withStageTiming("ARTIFACT_PERSISTENCE", job.id, () =>
    createEvidenceReportArtifact(db, {
      screeningRequestId,
      reportGenerationJobId: job.id,
      findings: outcome.findings,
      evidence,
      explanation: explanationResult.outcome === "AVAILABLE" ? explanationResult.explanation : undefined,
      ruleVersionsUsed: outcome.zoningApplied ? outcome.zoningApplied.appliedRules.map((r) => r.id) : activeRuleRows.map((r) => r.id),
      dataRetrievalTimestamps: Object.fromEntries(propertyContext.facts.map((f) => [f.factType, f.provenance.retrievalTimestamp])),
    })
  );

  await markJobComplete(db, job.id, artifact.id);
  logger.info("JOB_COMPLETE", { reportGenerationJobId: job.id, evidenceReportArtifactId: artifact.id });
}

/**
 * Unit 11 (ADUs) - Workflow A-1. A new detached ADU is placed on the parcel and measured exactly like a
 * shed (PostGIS distances against the King County parcel polygon, never client-supplied), then evaluated by
 * evaluate-adu.ts against the ACTIVE `adu` rules (a structurally separate query). Persists ordinary findings
 * plus the ADU feasibility summary and declared inputs as evidence only.
 */
/**
 * Whole-property report (Property Development Potential, 2026-12). Gathers the facts the other project types already gather - the lot's zoning, parcel area,
 * mapped existing buildings, mapped critical areas - reads the ACTIVE rules of every project type, and hands them to the pure assessment
 * (property-potential/assess.ts). Nothing here is a new regulatory evaluation; a fact that cannot be established stays unestablished (never a fabricated 0).
 */
async function runPropertyPotentialPipeline(
  db: Db,
  job: ReportGenerationJobRow,
  screeningRequestId: string,
  parcelId: string,
  propertyContext: Awaited<ReturnType<typeof assemblePropertyContext>>,
  geometryFact: PropertyFact<Polygon> | undefined,
  buildingFootprintsFact: PropertyFact<RawBuildingFootprint[]> | undefined,
  environmentalConstraintsFact: PropertyFact<CriticalAreaFinding[]> | undefined,
  zoningContext: ZoningContext,
  deps: PipelineDependencies
): Promise<void> {
  // Checkout sells this report only when the zoning can be read. If it cannot be read now, nothing at all could be assessed: fail the job (a paid order is
  // refunded) rather than deliver a report that answers nothing.
  if (!zoningContext.available) throw new Error("Seattle's zoning data could not be read while the whole-property report was being prepared, so no opportunity could be assessed.");
  // The report can be switched off after a checkout session was issued. A paid order for it is then failed and refunded, never discarded and never fulfilled.
  if (!isPropertyPotentialCoverageReady()) throw new Error("The whole-property report is not on offer, so a paid order for it is refunded rather than fulfilled.");
  // Checkout also sells it only for a lot the county records as a home, and that is checked again here: the record may have changed, or not be readable now.
  const useFact = getFact<PresentUseFactValue>(propertyContext, "county-present-use");
  if (useFact?.availabilityState === AvailabilityState.SOURCE_ERROR) throw new Error("King County's property record could not be read while the whole-property report was being prepared, so its use could not be established.");
  const presentUse: PresentUse = useFact?.availabilityState === AvailabilityState.AVAILABLE && useFact.value ? classifyPresentUse(useFact.value) : { kind: "UNRECORDED" };
  if (presentUse.kind !== "HOME") throw new Error(`King County's record no longer shows a home on this property (${presentUse.kind === "UNRECORDED" ? "no present use is recorded" : `recorded as ${presentUse.label ?? "something else"}`}), so the whole-property report was not produced.`);
  const parcelGeometryAvailable = geometryFact?.availabilityState === AvailabilityState.AVAILABLE && geometryFact.value !== undefined;
  const lotAreaSqFt = parcelGeometryAvailable ? await computeParcelAreaSqFt(db, geometryFact!.value!) : undefined;

  let existing: ExistingDevelopment | undefined;
  let existingUnavailableReason: string | undefined;
  let boundaryPolygonWgs84: GeographicPoint[] | undefined;
  let existingStructuresWgs84Display: { outlineId: string; footprintWgs84: GeographicPoint[]; areaSqFt?: number; classification: string }[] | undefined;
  if (parcelGeometryAvailable) boundaryPolygonWgs84 = await transformPolygonToWgs84(db, geometryFact!.value!);
  if (!parcelGeometryAvailable) {
    existingUnavailableReason = "The parcel boundary could not be retrieved";
  } else if (buildingFootprintsFact?.availabilityState !== AvailabilityState.AVAILABLE || !buildingFootprintsFact.value) {
    existingUnavailableReason = "Seattle's building outlines could not be retrieved for this parcel";
  } else {
    const structures = classifyExistingStructures(buildingFootprintsFact.value, buildingFootprintsFact.provenance, undefined);
    const coverage = await withStageTiming("SPATIAL_ANALYSIS", job.id, () =>
      computeExistingStructureCoverageSqFt(db, geometryFact!.value!, structures.map((st) => st.footprint))
    );
    const fact = buildExistingStructureCoverageFact(coverage);
    existing = { buildingCount: fact.footprintCount, mappedFootprintSqFt: fact.mappedFootprintAreaSqFt, caveat: fact.overCountCaveat };
    existingStructuresWgs84Display = await Promise.all(
      structures.map(async (st) => ({ outlineId: st.outlineId, footprintWgs84: await transformPolygonToWgs84(db, st.footprint), areaSqFt: st.areaSqFt, classification: st.classification }))
    );
  }

  const rulesByProject = {} as Record<CoreProjectType, RegulatoryRule[]>;
  for (const type of Object.keys(CORE_CLAIMS) as CoreProjectType[]) {
    rulesByProject[type] = [...(await listActiveRulesForProject(db, type)), ...(deps.testOnlyExtraActiveRules ?? []).filter((r) => r.applicableProjectType === type)];
  }

  const landmarkFact = getFact<LandmarkFactValue>(propertyContext, "landmark-designation");
  const landmarkChecked = landmarkFact?.availabilityState === AvailabilityState.AVAILABLE && landmarkFact.value !== undefined;

  const result = await withStageTiming("RULES_ENGINE", job.id, async () =>
    assessPropertyPotential({
      landmarkChecked,
      presentUse,
      parcelId,
      zoning: zoningContext,
      ...(lotAreaSqFt !== undefined ? { lotAreaSqFt } : {}),
      ...(existing ? { existing } : {}),
      ...(existingUnavailableReason ? { existingUnavailableReason } : {}),
      ...(environmentalConstraintsFact?.availabilityState === AvailabilityState.AVAILABLE && environmentalConstraintsFact.value ? { ecaFindings: environmentalConstraintsFact.value } : {}),
      rulesByProject,
    })
  );

  // The minimum useful report: at least one opportunity was actually assessed. A report that could assess none (for example, every rule set withdrawn since checkout) is not delivered.
  if (result.opportunities.every((o) => o.status === PotentialStatus.NOT_YET_SUPPORTED || o.status === PotentialStatus.NOT_APPLICABLE)) throw new Error("No opportunity could be assessed for this property when the whole-property report was being prepared, so no report was produced.");

  const evidence = [
    ...propertyContext.facts.map((f) => ({ factType: f.factType, value: f.value, provenance: f.provenance as unknown as Record<string, unknown> })),
    ...(boundaryPolygonWgs84 ? [{ factType: "parcel-boundary-wgs84-display", value: boundaryPolygonWgs84, provenance: {} }] : []),
    ...(existingStructuresWgs84Display ? [{ factType: "existing-structures-wgs84-display", value: existingStructuresWgs84Display, provenance: {} }] : []),
    { factType: "property-potential", value: result, provenance: {} },
  ];

  // No findings and no model explanation: the report is the deterministic assessment itself (its statuses summarize the facts attached to each opportunity).
  const { artifact } = await withStageTiming("ARTIFACT_PERSISTENCE", job.id, () =>
    createEvidenceReportArtifact(db, {
      screeningRequestId,
      reportGenerationJobId: job.id,
      findings: [],
      evidence,
      ruleVersionsUsed: result.ruleVersionsUsed,
      dataRetrievalTimestamps: Object.fromEntries(propertyContext.facts.map((f) => [f.factType, f.provenance.retrievalTimestamp])),
    })
  );

  await markJobComplete(db, job.id, artifact.id);
  logger.info("JOB_COMPLETE", { reportGenerationJobId: job.id, evidenceReportArtifactId: artifact.id });
}

async function runAduPipeline(
  db: Db,
  job: ReportGenerationJobRow,
  snapshot: ExistingPropertyScreeningRequestSnapshot,
  screeningRequestId: string,
  propertyContext: Awaited<ReturnType<typeof assemblePropertyContext>>,
  geometryFact: PropertyFact<Polygon> | undefined,
  buildingFootprintsFact: PropertyFact<RawBuildingFootprint[]> | undefined,
  ecaFindings: CriticalAreaFinding[],
  zoningContext: ZoningContext,
  deps: PipelineDependencies
): Promise<void> {
  requireReadableZoning(zoningContext, propertyContext, "ADU");
  const details = snapshot.projectDetails as AduProjectConfiguration;
  const conversionDetails = details.aduType === "CONVERSION_EXISTING" ? details : undefined;
  const newDetails = details.aduType === "DETACHED_NEW" ? details : undefined;
  const attachedDetails = details.aduType === "ATTACHED_TO_HOUSE" ? details : undefined;
  // An attached ADU is declared only: no building outlines, lot-line roles or placement are used.
  const dwellingSelectionInput = newDetails?.primaryDwellingSelection ?? conversionDetails?.primaryDwellingSelection;
  const frequentTransitFact = getFact<FrequentTransitFactValue>(propertyContext, "frequent-transit-service-area");
  const parcelGeometryAvailable = geometryFact?.availabilityState === AvailabilityState.AVAILABLE && geometryFact.value !== undefined;

  let rawParcelAreaSqFt: number | undefined;
  let spatialEvidenceQuality: EvidenceQuality | undefined;
  let boundaryPolygonWgs84: GeographicPoint[] | undefined;
  let footprintProjected: Polygon | undefined;
  let footprintWgs84: GeographicPoint[] | undefined;
  let distances: Awaited<ReturnType<typeof computeSetbackDistances>>["distances"] | undefined;
  let setbackEvidenceGapReason: string | undefined;
  let roleGaps: ReturnType<typeof deriveStreetFrontageRoleGapReasons> | undefined;

  if (parcelGeometryAvailable) {
    rawParcelAreaSqFt = await computeParcelAreaSqFt(db, geometryFact!.value!);
  }

  // Existing buildings: classify (re-validating the customer's main-house selection against THIS fetch).
  let existingStructures: ExistingStructure[] | undefined;
  let existingStructuresWgs84Display: { outlineId: string; footprintWgs84: GeographicPoint[]; areaSqFt?: number; classification: string }[] | undefined;
  let existingStructureCoverageFact: ExistingStructureCoverageFact | undefined;
  let distanceToDwellingFt: number | undefined;
  let nearestOtherStructure: AduProjectDetails["nearestOtherStructure"];
  let dwellingSelectionNotMatchedExplanation: string | undefined;
  let primaryDwellingFound = false;
  let convertedStructure: ExistingStructure | undefined;
  let structureNotMatchedReason: string | undefined;
  let footprintInsideParcelFraction: number | undefined;

  const buildingsFetched = Boolean(buildingFootprintsFact?.availabilityState === AvailabilityState.AVAILABLE && buildingFootprintsFact.value);
  let structures: ExistingStructure[] | undefined;
  if (buildingsFetched && !attachedDetails) structures = classifyExistingStructures(buildingFootprintsFact!.value!, buildingFootprintsFact!.provenance, dwellingSelectionInput);
  const primaryDwelling = structures ? findPrimaryDwelling(structures) : undefined;

  if (conversionDetails) {
    // The footprint of a conversion is the mapped outline of the building the customer chose, never a drawn rectangle.
    if (!conversionDetails.convertedStructure) structureNotMatchedReason = "no building was chosen.";
    else if (!buildingsFetched) structureNotMatchedReason = "Seattle's building outlines could not be retrieved for this parcel.";
    else {
      convertedStructure = structures!.find((st) => st.outlineId === conversionDetails.convertedStructure!.outlineId);
      if (!convertedStructure) structureNotMatchedReason = "it is no longer among the mapped buildings on this parcel.";
      else if (primaryDwelling && primaryDwelling.outlineId === convertedStructure.outlineId) {
        structureNotMatchedReason = "it is the building you identified as your main house.";
        convertedStructure = undefined;
      }
    }
    if (convertedStructure) footprintProjected = convertedStructure.footprint;
    if (parcelGeometryAvailable && footprintProjected && conversionDetails.lotLineRoleAssignment) {
      spatialEvidenceQuality = geometryFact!.provenance.evidenceQuality;
      const computed = await withStageTiming("SPATIAL_ANALYSIS", job.id, () =>
        computeSetbackDistancesForFootprint(db, geometryFact!.value!, footprintProjected!, conversionDetails.lotLineRoleAssignment!)
      );
      distances = computed.distances;
    }
  } else if (newDetails && parcelGeometryAvailable && newDetails.proposedPlacement && newDetails.lotLineRoleAssignment) {
    spatialEvidenceQuality = geometryFact!.provenance.evidenceQuality;
    const computed = await withStageTiming("SPATIAL_ANALYSIS", job.id, () =>
      computeSetbackDistances(db, geometryFact!.value!, newDetails.proposedPlacement!, { widthFt: newDetails.widthFt, depthFt: newDetails.depthFt }, newDetails.lotLineRoleAssignment!)
    );
    distances = computed.distances;
    footprintProjected = computed.footprintProjected;
    if (footprintProjected) footprintInsideParcelFraction = await computeFootprintInsideFraction(db, geometryFact!.value!, footprintProjected);
  }

  const roles = newDetails?.lotLineRoleAssignment ?? conversionDetails?.lotLineRoleAssignment;
  if (distances !== undefined || (parcelGeometryAvailable && footprintProjected && roles)) {
    if (roles?.status === LotLineRoleStatus.INSUFFICIENT) {
      setbackEvidenceGapReason = "The front, rear, and side property lines could not be confidently identified for this parcel's shape.";
    }
    if (roles) {
      roleGaps = deriveStreetFrontageRoleGapReasons({
        multipleFrontageAnswer: roles.multipleFrontageAnswer,
        rearAlsoFacesStreet: roles.rearAlsoFacesStreet,
        hasUnresolvedStreetFrontage: Boolean(distances?.unresolvedStreetFrontageDistancesFt && Object.keys(distances.unresolvedStreetFrontageDistancesFt).length > 0),
      });
    }
  }
  if (parcelGeometryAvailable) {
    boundaryPolygonWgs84 = await transformPolygonToWgs84(db, geometryFact!.value!);
    if (footprintProjected) footprintWgs84 = await transformPolygonToWgs84(db, footprintProjected);
  }

  const buildingFootprintsAvailable = buildingsFetched && Boolean(footprintProjected);
  if (structures) {
    existingStructures = structures;
    existingStructuresWgs84Display = await Promise.all(
      structures.map(async (st) => ({ outlineId: st.outlineId, footprintWgs84: await transformPolygonToWgs84(db, st.footprint), areaSqFt: st.areaSqFt, classification: st.classification }))
    );
    primaryDwellingFound = Boolean(primaryDwelling);
    if (footprintProjected) {
      if (primaryDwelling) {
        distanceToDwellingFt = await withStageTiming("SPATIAL_ANALYSIS", job.id, () => computeDistanceToDwelling(db, footprintProjected!, primaryDwelling.footprint));
      }
      for (const st of structures) {
        if (primaryDwelling && st.outlineId === primaryDwelling.outlineId) continue;
        if (convertedStructure && st.outlineId === convertedStructure.outlineId) continue;
        const d = await computeDistanceToDwelling(db, footprintProjected!, st.footprint);
        if (!nearestOtherStructure || d < nearestOtherStructure.distanceFt) nearestOtherStructure = { distanceFt: d, areaSqFt: st.areaSqFt };
      }
    }
    // Coverage needs the parcel polygon: with building outlines but no parcel geometry there is no coverage fact (never a computation on nothing).
    if (parcelGeometryAvailable) {
      const coverage = await withStageTiming("SPATIAL_ANALYSIS", job.id, () =>
        computeExistingStructureCoverageSqFt(db, geometryFact!.value!, structures!.map((st) => st.footprint))
      );
      existingStructureCoverageFact = buildExistingStructureCoverageFact(coverage);
    }
  }
  const dwellingGapCase = selectDwellingSeparationEvidenceGapCase({
    buildingFootprintsAvailable,
    footprintProjected: Boolean(footprintProjected),
    primaryDwellingFound,
    primaryDwellingSelectionStatus: dwellingSelectionInput?.status === "SELECTED" ? "SELECTED" : undefined,
  });
  const dwellingEvidenceGapReason = deriveDwellingSeparationEvidenceGapReason({ case: dwellingGapCase });
  if (dwellingGapCase === "SELECTION_NOT_MATCHED") dwellingSelectionNotMatchedExplanation = dwellingEvidenceGapReason;

  const project: AduProjectDetails = {
    projectType: "adu",
    aduType: details.aduType,
    ...(newDetails ? { widthFt: newDetails.widthFt, depthFt: newDetails.depthFt, heightFt: newDetails.heightFt } : {}),
    ...(conversionDetails
      ? {
          conversion: {
            structureAreaSqFt: convertedStructure?.areaSqFt,
            ...(structureNotMatchedReason !== undefined ? { structureNotMatchedReason } : {}),
            existedBeforeJuly2023: conversionDetails.existedBeforeJuly2023,
            keepsFootprintAndHeight: conversionDetails.keepsFootprintAndHeight,
          },
        }
      : {}),
    ...(attachedDetails
      ? { attached: { grossFloorAreaSqFt: attachedDetails.grossFloorAreaSqFt, includesAddition: attachedDetails.includesAddition, portionExistedBeforeJuly2023: attachedDetails.portionExistedBeforeJuly2023 } }
      : { stories: (newDetails ?? conversionDetails)!.stories }),
    bedrooms: details.bedrooms,
    alleyAdjacent: attachedDetails ? false : (newDetails ?? conversionDetails)!.alleyAdjacent,
    existingPrincipalDwellingUnits: details.existingPrincipalDwellingUnits,
    existingAduCount: details.existingAduCount,
    existingHouseBuiltBefore1982: details.existingHouseBuiltBefore1982,
    existingChargeableFloorAreaSqFt: details.existingChargeableFloorAreaSqFt,
    distanceToRearLotLineFt: distances?.distanceToRearLotLineFt,
    distanceToSideLotLineFt: distances?.distanceToSideLotLineFt,
    distanceToFrontLotLineFt: distances?.distanceToFrontLotLineFt,
    distanceToDwellingFt,
    nearestOtherStructure,
    footprintInsideParcelFraction,
    spatialEvidenceQuality,
    setbackEvidenceGapReason,
    sideEdgeDistancesFt: distances?.sideEdgeDistancesFt,
    unresolvedStreetFrontageDistancesFt: distances?.unresolvedStreetFrontageDistancesFt,
    frontRoleEvidenceGapReason: roleGaps?.frontRoleEvidenceGapReason,
    rearRoleEvidenceGapReason: roleGaps?.rearRoleEvidenceGapReason,
    sideRoleEvidenceGapReason: roleGaps?.sideRoleEvidenceGapReason,
    dwellingSeparationEvidenceGapReason: dwellingEvidenceGapReason,
  };

  const activeRuleRows = await db
    .select()
    .from(regulatoryRules)
    .where(and(eq(regulatoryRules.lifecycleState, LifecycleState.ACTIVE), eq(regulatoryRules.applicableWorkflowType, "EXISTING_PROPERTY"), eq(regulatoryRules.applicableProjectType, ProjectType.ADU)));

  // Neighborhood Commercial and Commercial zones (SMC 23.47A.014): setbacks exist only where a residential zone abuts the lot or is across an alley from it, so the zoning
  // within a short distance of the lot is read (a failed read is UNKNOWN, never "no neighbor"); the height limit is the number mapped in the designation (23.47A.012).
  const lotIsCommercial = zoningContext.lotZones.some((z) => z.designation.family === "NC" || z.designation.family === "C");
  let neighborsFact: ZoningFactValue | undefined;
  let neighborsError: string | undefined;
  if (lotIsCommercial && parcelGeometryAvailable) {
    try {
      const buffered = await bufferPolygon(db, geometryFact!.value!, ADJACENCY_BUFFER_FT);
      neighborsFact = await withStageTiming("PROPERTY_INTELLIGENCE", job.id, () => queryZoningForPolygon(buffered, 8000, "PARCEL"));
      if (neighborsFact.coveredFraction < MIN_COVERED_FRACTION) {
        neighborsFact = undefined;
        neighborsError = "Seattle's zoning data did not cover all of the area next to the property";
      }
    } catch (error) {
      neighborsError = "Seattle's zoning data near the property could not be read";
      logger.warn("SOURCE_FAILURE", { reportGenerationJobId: job.id, error: error instanceof Error ? error.message : String(error) });
    }
  } else if (lotIsCommercial) {
    neighborsError = "the property boundary was not available to check the zoning next to it";
  }
  const aduZoningFact = getFact<ZoningFactValue>(propertyContext, "zoning");
  const aduLandmarkFact = getFact<LandmarkFactValue>(propertyContext, "landmark-designation");
  const aduZoningContext = lotIsCommercial
    ? buildZoningContext({
        lot: aduZoningFact?.availabilityState === AvailabilityState.AVAILABLE ? aduZoningFact.value : undefined,
        ...(aduLandmarkFact?.availabilityState === AvailabilityState.AVAILABLE && aduLandmarkFact.value ? { landmark: aduLandmarkFact.value } : {}),
        ...(aduLandmarkFact && aduLandmarkFact.availabilityState !== AvailabilityState.AVAILABLE ? { landmarkUnavailable: true } : {}),
        ...(neighborsFact ? { neighbors: neighborsFact } : {}),
        ...(neighborsError ? { neighborsError } : {}),
      })
    : zoningContext;
  const mappedHeights = new Set(aduZoningContext.lotZones.filter((z) => z.designation.family === "NC" || z.designation.family === "C").map((z) => /-(\d+)$/.exec(z.designation.baseZone)?.[1]));
  const mappedHeightFt = lotIsCommercial && mappedHeights.size === 1 && [...mappedHeights][0] !== undefined && aduZoningContext.lotZones.every((z) => z.designation.family === "NC" || z.designation.family === "C") ? Number([...mappedHeights][0]) : undefined;
  if (aduZoningContext.adjacentResidential) {
    project.abutsResidentialZone = aduZoningContext.adjacentResidential.status;
    project.adjacentResidentialZones = aduZoningContext.adjacentResidential.zones;
  }

  const outcome = await withStageTiming("RULES_ENGINE", job.id, async () =>
    evaluateAdu({
      project,
      site: {
        ...(mappedHeightFt !== undefined ? { mappedHeightFt } : {}),
        parcelAreaSqFt: rawParcelAreaSqFt,
        existingMappedCoverageSqFt: existingStructureCoverageFact?.mappedFootprintAreaSqFt,
        inFrequentTransitServiceArea: frequentTransitFact?.availabilityState === AvailabilityState.AVAILABLE ? frequentTransitFact.value?.inFrequentTransitServiceArea : undefined,
        ecaFindings,
      },
      candidateActiveRules: withExtraRules(activeRuleRows, ProjectType.ADU, deps),
      zoningContext: aduZoningContext,
    })
  );

  const findingsForExplanation = selectFindingsForExplanation(outcome.findings);
  const explanationResult = await explainWithDurableRefs(deps, job.id, findingsForExplanation, outcome.findings);

  const evidence = [
    ...propertyContext.facts.map((f) => ({ factType: f.factType, value: f.value, provenance: f.provenance as unknown as Record<string, unknown> })),
    ...(boundaryPolygonWgs84 ? [{ factType: "parcel-boundary-wgs84-display", value: boundaryPolygonWgs84, provenance: {} }] : []),
    ...(footprintWgs84 ? [{ factType: "proposed-footprint-wgs84-display", value: footprintWgs84, provenance: {} }] : []),
    ...(existingStructures ? [{ factType: "existing-structures-classified", value: existingStructures, provenance: {} }] : []),
    ...(existingStructuresWgs84Display ? [{ factType: "existing-structures-wgs84-display", value: existingStructuresWgs84Display, provenance: {} }] : []),
    ...(dwellingSelectionNotMatchedExplanation ? [{ factType: "dwelling-selection-outcome", value: { outcome: "SELECTION_NOT_MATCHED", explanation: dwellingSelectionNotMatchedExplanation }, provenance: {} }] : []),
    ...(existingStructureCoverageFact ? [existingStructureCoverageEvidenceEntry(existingStructureCoverageFact)] : []),
    ...(neighborsFact ? [{ factType: "zoning-adjacent", value: neighborsFact, provenance: {} }] : []),
    ...assembleAduEvidence(outcome),
  ];

  const { artifact } = await withStageTiming("ARTIFACT_PERSISTENCE", job.id, () =>
    createEvidenceReportArtifact(db, {
      screeningRequestId,
      reportGenerationJobId: job.id,
      findings: outcome.findings,
      evidence,
      explanation: explanationResult.outcome === "AVAILABLE" ? explanationResult.explanation : undefined,
      ruleVersionsUsed: outcome.zoningApplied ? outcome.zoningApplied.appliedRules.map((r) => r.id) : activeRuleRows.map((r) => r.id),
      dataRetrievalTimestamps: Object.fromEntries(propertyContext.facts.map((f) => [f.factType, f.provenance.retrievalTimestamp])),
    })
  );

  await markJobComplete(db, job.id, artifact.id);
  logger.info("JOB_COMPLETE", { reportGenerationJobId: job.id, evidenceReportArtifactId: artifact.id });
}

/**
 * Unit 5 (Vacant Land) Regulatory Evaluation - Workflow U5-2. Called from within
 * `runReportGenerationPipeline`'s own try/catch (never a separate error boundary) - a thrown
 * `SpatialComputationError` (a true PostGIS execution failure, distinct from a
 * DATA_QUALITY_UNRESOLVED result returned normally) propagates up into that SAME existing
 * markJobFailed path, per NFR-U5-25/-28 - no new failure-state machine for vacant-land.
 */
async function runVacantLandPipeline(
  db: Db,
  job: ReportGenerationJobRow,
  snapshot: VacantLandScreeningRequestSnapshot,
  screeningRequestId: string,
  geometryFact: PropertyFact<Polygon> | undefined,
  deps: PipelineDependencies
): Promise<void> {
  // PROPERTY_INTELLIGENCE was already timed/assembled once by the caller before branching here
  // (runReportGenerationPipeline) - Property Resolution has no workflow-specific behavior
  // (Workflow U5-1), so it is not repeated for this workflow.
  //
  // Code Generation review Correction 5A - a missing parcel area is left undefined (unknown),
  // NEVER defaulted to 0. `rawParcelAreaSqFt` is genuinely optional in DensityFacts/
  // BuildableEnvelopeFacts for exactly this reason.
  const rawParcelAreaSqFt =
    geometryFact?.availabilityState === AvailabilityState.AVAILABLE && geometryFact.value ? await computeParcelAreaSqFt(db, geometryFact.value) : undefined;

  const densityFacts: DensityFacts = {
    rawParcelAreaSqFt,
    // U16 - the D.6/E-corrected divisor. No production ECA area-of-overlap capability is
    // integrated in this unit (the same gap BR-U4-7 already found) - stays undefined (fail-closed),
    // never silently defaulted to rawParcelAreaSqFt.
    densityCountableLotAreaSqFt: undefined,
  };

  // LotLineRoles - this unit's UI has no role-establishment interaction (Code Generation Part 1,
  // item 9) - INSUFFICIENT is the honest, expected status for every real evaluation today. Never
  // inferred from polygon shape. (The postgis-adapter functions remain fully exercisable with a
  // synthetic ESTABLISHED+roles value - see tests/spatial-analysis/vacant-land-postgis-adapter.test.ts.)
  const lotLineRoles: LotLineRoles = { status: "INSUFFICIENT" };

  // Query ACTIVE rules scoped to { workflowType: "VACANT_LAND" } - a structurally separate query
  // from the EXISTING_PROPERTY path's applicableProjectType query (Correction 4/NFR-U5-6/-7),
  // never an OR that could accidentally match both.
  const activeVacantLandRuleRows = await db
    .select()
    .from(regulatoryRules)
    .where(and(eq(regulatoryRules.lifecycleState, LifecycleState.ACTIVE), eq(regulatoryRules.applicableWorkflowType, "VACANT_LAND")));
  const candidateActiveRules = rowsToRegulatoryRules(activeVacantLandRuleRows).filter((r) => toApplicabilityScope(r).workflowType === "VACANT_LAND");

  // Correction 3 - the bounded 4-scenario family, each independently sourcing its own setback
  // profile from an ACTIVE VACANT_LAND_SETBACK rule scoped to that scenarioId - NEVER a hardcoded
  // placeholder profile (Correction 1C). A scenario with no ACTIVE setback rule gets
  // NO_ACTIVE_COVERAGE for its buildable envelope, with no PostGIS call for that part at all.
  const scenarioBuildableEnvelopes: Record<string, BuildableEnvelopeFacts> = {};
  for (const { scenarioId } of SCENARIO_DEFINITIONS) {
    const setbackRule = findActiveScenarioRule(candidateActiveRules, "VACANT_LAND_SETBACK", scenarioId);
    const setbackProfile = setbackRule ? (setbackRule.ruleSpecification as unknown as VacantLandSetbackRuleSpec) : undefined;

    const setbackGeometryResult =
      geometryFact?.availabilityState === AvailabilityState.AVAILABLE && geometryFact.value
        ? await computeSetbackConstrainedArea(db, geometryFact.value, lotLineRoles, setbackProfile)
        : setbackProfile === undefined
          ? ({ status: "NO_ACTIVE_COVERAGE" } as const)
          : ({ status: "REQUIRES_VERIFICATION", reason: "Parcel geometry is not available for this evaluation." } as const);

    const ecaResult =
      geometryFact?.availabilityState === AvailabilityState.AVAILABLE && geometryFact.value
        ? await computeEcaExclusionGeometry(db, geometryFact.value, undefined)
        : ({ status: "REQUIRES_VERIFICATION", reason: "Parcel geometry is not available for this evaluation." } as const);

    // Correction 5D - a known-unresolved applicable Table A footnote exception GATES the final
    // envelope. No footnote-exception data source is integrated in this unit, so this stays
    // REQUIRES_VERIFICATION for every real evaluation today - buildableAreaSqFt/buildablePolygon
    // are therefore never populated below, an honest, disclosed consequence, not an oversight.
    const footnoteExceptionStatus: BuildableEnvelopeFacts["footnoteExceptionStatus"] = "REQUIRES_VERIFICATION";

    let buildableAreaSqFt: number | undefined;
    let buildablePolygon: BuildableEnvelopeFacts["buildablePolygon"];
    if (
      setbackGeometryResult.status === "ESTABLISHED" &&
      (ecaResult.status === "NOT_APPLICABLE" || ecaResult.status === "KNOWN") &&
      footnoteExceptionStatus !== "REQUIRES_VERIFICATION"
    ) {
      const combined = await computeBuildableEnvelope(db, setbackGeometryResult.polygon, ecaResult.status === "KNOWN" ? ecaResult.excludedGeometry : undefined);
      buildableAreaSqFt = combined.areaSqFt;
      buildablePolygon = combined.polygon;
    }

    scenarioBuildableEnvelopes[scenarioId] = {
      rawParcelAreaSqFt,
      setbackConstrainedArea:
        setbackGeometryResult.status === "ESTABLISHED"
          ? { ...setbackGeometryResult, appliedRule: toAppliedRuleRef(setbackRule!) }
          : setbackGeometryResult,
      ecaExclusionArea: ecaResult,
      footnoteExceptionStatus,
      buildableAreaSqFt,
      buildablePolygon,
    };
  }

  const outcome = await withStageTiming("RULES_ENGINE", job.id, () =>
    Promise.resolve(
      evaluateVacantLand({
        candidateActiveRules,
        buildabilityApplicability: {},
        densityFacts,
        lotLineRoles,
        scenarioBuildableEnvelopes,
      })
    )
  );

  const vacantLandFindings = [...outcome.buildabilityFindings, ...outcome.diligenceRisks];
  const explanationResult = await explainWithDurableRefs(deps, job.id, vacantLandFindings, vacantLandFindings);

  const evidence = [
    { factType: "vacant-land-screening-intent", value: snapshot.screeningIntent, provenance: {} },
    { factType: "vacant-land-scenarios", value: outcome.scenarios, provenance: {} },
    { factType: "uncovered-constraint-types", value: outcome.uncoveredConstraintTypes, provenance: {} },
  ];

  const { artifact } = await withStageTiming("ARTIFACT_PERSISTENCE", job.id, () =>
    createEvidenceReportArtifact(db, {
      screeningRequestId,
      reportGenerationJobId: job.id,
      findings: vacantLandFindings,
      evidence,
      explanation: explanationResult.outcome === "AVAILABLE" ? explanationResult.explanation : undefined,
      ruleVersionsUsed: activeVacantLandRuleRows.map((r) => r.id),
      dataRetrievalTimestamps: {},
    })
  );

  await markJobComplete(db, job.id, artifact.id);
  logger.info("JOB_COMPLETE", { reportGenerationJobId: job.id, evidenceReportArtifactId: artifact.id });
}

/**
 * Unit 4 (business-rules.md BR-U4-7, revised through the final targeted correction). Assembles
 * LotCoverageFacts server-side, never from client-asserted derived numbers (BR-U4-8).
 *
 * `excludedLotAreaSqFt`/`countableLotAreaSqFt` are always left undefined - no production ECA
 * area-of-overlap capability exists today (confirmed against the actual codebase during
 * Functional Design's Correction 2 pass), so `minimumCoverageFloor` is always
 * REQUIRES_VERIFICATION with the 625 sq ft statutory minimum, never NOT_APPLICABLE - this project
 * can never confirm a parcel has no SMC 23.44.080.B-listed area at all.
 *
 * `applicableCoveragePercentage` follows the corrected L1/L5/L6 resolution: `stackedDwellingUnits
 * === false` rules out L6 only, never L5 (whose applicability cannot be independently established
 * at all today, per BR-U4-7) - so this never reaches ESTABLISHED(50, L1_DEFAULT) for any real
 * request; that branch exists in the type for a future unit that integrates transit-area data.
 */
function buildLotCoverageFacts(rawParcelAreaSqFt: number, garageDetails: GarageProjectConfiguration): LotCoverageFacts {
  const applicableCoveragePercentage: LotCoverageFacts["applicableCoveragePercentage"] =
    garageDetails.stackedDwellingUnits === true
      ? { status: "ESTABLISHED", percent: 60, basis: "L6_STACKED_BONUS" }
      : garageDetails.stackedDwellingUnits === false
        ? {
            status: "REQUIRES_VERIFICATION",
            reason:
              "This lot does not have stacked dwelling units (SMC 23.44.080.G ruled out), but whether it qualifies for the separate frequent-transit-area multi-unit 60% provision (SMC 23.44.080.F) cannot currently be established - no transit-service-area data source is integrated.",
          }
        : {
            status: "REQUIRES_VERIFICATION",
            reason:
              "Whether this lot qualifies for either SMC 23.44.080.F's frequent-transit-area multi-unit provision or SMC 23.44.080.G's stacked-dwelling-units provision (both raise the allowed coverage from 50% to 60%) has not been established.",
          };

  return {
    rawParcelAreaSqFt,
    proposedGarageCountableFootprintSqFt: garageDetails.widthFt * garageDetails.depthFt,
    existingStructuresCountableFootprintSqFt: garageDetails.existingStructuresFootprintSqFt,
    excludedLotAreaSqFt: undefined,
    countableLotAreaSqFt: undefined,
    applicableCoveragePercentage,
    minimumCoverageFloor: {
      status: "REQUIRES_VERIFICATION",
      statutoryMinimumSqFt: 625,
      reason:
        "Whether this parcel contains any SMC 23.44.080.B-listed area (which would trigger SMC 23.44.080.D's minimum coverage floor) cannot currently be established - no production critical-area area-of-overlap capability is integrated.",
    },
    allowedCoverageSqFt: undefined,
  };
}

function rowsToRegulatoryRules(rows: (typeof regulatoryRules.$inferSelect)[]): RegulatoryRule[] {
  return rows.map((r) => ({
    id: r.id,
    subject: r.subject,
    applicableProjectType: r.applicableProjectType ?? undefined,
    applicableWorkflowType: (r.applicableWorkflowType ?? undefined) as RegulatoryRule["applicableWorkflowType"],
    applicableZone: r.applicableZone,
    ruleSpecification: r.ruleSpecification as Record<string, unknown>,
    citation: r.citation as RegulatoryRule["citation"],
    lifecycleState: r.lifecycleState,
    tier: r.tier ?? undefined,
    caveats: r.caveats as RegulatoryRule["caveats"],
    testCases: r.testCases as RegulatoryRule["testCases"],
    verificationHistory: r.verificationHistory as RegulatoryRule["verificationHistory"],
    supersedesRuleId: r.supersedesRuleId ?? undefined,
    supersededByRuleId: r.supersededByRuleId ?? undefined,
    isTestOnlyFixture: r.isTestOnlyFixture,
    acceptedEvidenceQuality: r.acceptedEvidenceQuality as RegulatoryRule["acceptedEvidenceQuality"],
    approvalRecord: (r.approvalRecord as RegulatoryRule["approvalRecord"]) ?? undefined,
  }));
}

function rowsToInferencePolicies(rows: (typeof inferencePolicies.$inferSelect)[]): InferencePolicy[] {
  return rows.map((p) => ({
    id: p.id,
    subject: p.subject,
    derivationMethod: p.derivationMethod,
    citationOrBasis: p.citationOrBasis,
    lifecycleState: p.lifecycleState,
    version: p.version,
    isTestOnlyFixture: p.isTestOnlyFixture,
  }));
}
