/**
 * Purchase eligibility with I/O (citywide zoning coverage, 2026-10-09): reads the property's zoning from Seattle's layer, the ACTIVE rules from the
 * database and - for a placed project - the footprint's own zoning, then applies the pure rule in eligibility.ts. Server-only.
 */

import type { Db } from "../db/client.js";
import { fetchParcelBoundaryPolygon } from "../property-intelligence/king-county-parcel-geometry.js";
import { queryZoningForPolygon } from "../property-intelligence/seattle-zoning.js";
import type { ZoningFactValue } from "../property-intelligence/seattle-zoning.js";
import { fetchPresentUse } from "../property-intelligence/king-county-present-use.js";
import { SourceRecordNotFoundError } from "../property-intelligence/types.js";
import { isPropertyPotentialCoverageReady } from "../screening-request/authorization.js";
import { classifyPresentUse, presentUseRefusal } from "../property-potential/present-use.js";
import type { PresentUse } from "../property-potential/present-use.js";
import { listActiveRulesForProject } from "../regulatory-rule-governance/repository.js";
import { computeProposedFootprint } from "../spatial-analysis/postgis-adapter.js";
import type { Polygon } from "../spatial-analysis/types.js";
import { logger } from "../shared/logger.js";
import { buildZoningContext } from "./context.js";
import type { ZoningContext } from "./context.js";
import { isCoreProjectType, CORE_CLAIMS, PROJECT_NOUN_PLURAL } from "./core-claims.js";
import type { CoreProjectType } from "./core-claims.js";
import { evaluatePurchaseEligibility } from "./eligibility.js";
import type { PurchaseEligibility } from "./eligibility.js";

const ZONING_TIMEOUT_MS = 8000;

interface ZoningRead {
  context: ZoningContext;
  boundary?: Polygon;
}

async function readLotZoning(parcelId: string): Promise<ZoningRead> {
  let boundary: Polygon;
  try {
    boundary = await fetchParcelBoundaryPolygon(parcelId);
  } catch (error) {
    logger.warn("SOURCE_FAILURE", { sourceId: "king-county-parcel-polygon", stage: "ELIGIBILITY", error: error instanceof Error ? error.message : String(error) });
    return { context: buildZoningContext({ lot: undefined }) };
  }
  let lot: ZoningFactValue | undefined;
  try {
    lot = await queryZoningForPolygon(boundary, ZONING_TIMEOUT_MS, "PARCEL");
  } catch (error) {
    logger.warn("SOURCE_FAILURE", { sourceId: "seattle-zoning", stage: "ELIGIBILITY", error: error instanceof Error ? error.message : String(error) });
  }
  return { context: buildZoningContext({ lot }), boundary };
}

/**
 * The whole-property report is sold only when at least one development opportunity can be assessed for the property's zoning; otherwise it would mostly say what it
 * cannot cover. Derived from the per-project answers, so it can never disagree with them.
 */
export function propertyPotentialEligibility(context: ZoningContext, byProjectType: Record<CoreProjectType, PurchaseEligibility>): PurchaseEligibility {
  const supported = (Object.keys(byProjectType) as CoreProjectType[]).filter((t) => byProjectType[t].eligible);
  const labels = context.lotZones.map((z) => z.designation.raw);
  if (supported.length > 0) return { eligible: true, zoneLabels: labels, coveredClaims: supported.map((t) => PROJECT_NOUN_PLURAL[t]), unresolvedNotes: [] };
  // Nothing can be assessed: say why in the project-level answer that explains the zone best (the ADU one, which names the zone and what is missing).
  const first = byProjectType.adu;
  if (!first.eligible && (first.code === "ZONING_UNAVAILABLE" || first.code === "ZONING_UNRESOLVED")) return first;
  return {
    eligible: false,
    code: "ZONE_NOT_YET_SUPPORTED",
    message: `Seattle zoning data maps this property as ${labels.join(" and ") || "a zone Permit Preflight does not recognize"}. Permit Preflight cannot yet assess any development opportunity in that zone, so a whole-property report would mostly say it cannot evaluate them. Nothing was charged.`,
    zoneLabels: labels,
    missingClaims: [],
    retryable: false,
  };
}

/** The county's recorded use, or undefined when it could not be read just now. A parcel the county has no record of is "unrecorded", not a failure. */
async function readPresentUse(parcelId: string): Promise<PresentUse | undefined> {
  try {
    return classifyPresentUse(await fetchPresentUse(parcelId));
  } catch (error) {
    if (error instanceof SourceRecordNotFoundError) return { kind: "UNRECORDED" };
    logger.warn("SOURCE_FAILURE", { sourceId: "king-county-gis", stage: "ELIGIBILITY", error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

/** The whole-property report is also sold only for a lot the county records as a home. Zoning is answered first: it says more about an unsupported property. */
export function withPresentUse(zoningAnswer: PurchaseEligibility, use: PresentUse | undefined): PurchaseEligibility {
  if (!zoningAnswer.eligible) return zoningAnswer;
  const base = { eligible: false as const, zoneLabels: zoningAnswer.zoneLabels, missingClaims: [] };
  if (!use) return { ...base, code: "PROPERTY_USE_UNAVAILABLE", message: "King County's property record could not be read just now, so Permit Preflight cannot tell whether this report fits the property. Nothing was charged; please try again in a few minutes.", retryable: true };
  const refusal = presentUseRefusal(use);
  return refusal ? { ...base, code: "PROPERTY_USE_NOT_SUPPORTED", message: refusal, retryable: false } : zoningAnswer;
}

/** Lot-level advisory for every project type, shown before the customer enters any details. Not the checkout gate. */
export async function checkParcelZoningEligibility(
  db: Db,
  parcelId: string
): Promise<{ zoneLabels: string[]; byProjectType: Record<CoreProjectType, PurchaseEligibility>; propertyPotential: PurchaseEligibility }> {
  const { context } = await readLotZoning(parcelId);
  const types = Object.keys(CORE_CLAIMS) as CoreProjectType[];
  const byProjectType = {} as Record<CoreProjectType, PurchaseEligibility>;
  for (const type of types) {
    byProjectType[type] = evaluatePurchaseEligibility({ projectType: type, zoning: context, activeRules: await listActiveRulesForProject(db, type), requireAllZones: false });
  }
  const zoningAnswer = propertyPotentialEligibility(context, byProjectType);
  // The county record is read only where the whole-property report is offered: with it off, this advisory serves the live project screenings unchanged.
  const propertyPotential = zoningAnswer.eligible && isPropertyPotentialCoverageReady() ? withPresentUse(zoningAnswer, await readPresentUse(parcelId)) : zoningAnswer;
  return { zoneLabels: context.lotZones.map((z) => z.designation.raw), byProjectType, propertyPotential };
}

export interface EligibilityRequest {
  projectType: string | null;
  confirmedParcelId: string;
  projectDetails: unknown;
}

/** The authoritative gate used by checkout: the project's own zones (the footprint's, when it is placed on a lot with more than one designation). */
export async function checkZoningPurchaseEligibility(db: Db, request: EligibilityRequest): Promise<PurchaseEligibility> {
  // The whole-property report has no footprint: it is answered from the lot's zones, for every project type it assesses.
  if (request.projectType === "property-potential") return (await checkParcelZoningEligibility(db, request.confirmedParcelId)).propertyPotential;
  if (!isCoreProjectType(request.projectType)) return { eligible: true, zoneLabels: [], coveredClaims: [], unresolvedNotes: [] };
  const { context, boundary } = await readLotZoning(request.confirmedParcelId);
  let zoning = context;
  if (context.available && context.lotZones.length > 1 && boundary) {
    const details = request.projectDetails as { proposedPlacement?: { anchor: { lat: number; lng: number }; orientationDeg: number }; widthFt?: number; depthFt?: number; lotLineRoleAssignment?: { status?: string } } | null;
    if (details?.proposedPlacement && typeof details.widthFt === "number" && typeof details.depthFt === "number") {
      try {
        const footprint = await computeProposedFootprint(db, boundary, details.proposedPlacement, { widthFt: details.widthFt, depthFt: details.depthFt });
        const footprintZoning = await queryZoningForPolygon(footprint, ZONING_TIMEOUT_MS, "PROJECT_FOOTPRINT");
        zoning = buildZoningContext({ lot: lotFactFrom(context), footprint: footprintZoning });
      } catch (error) {
        logger.warn("SOURCE_FAILURE", { sourceId: "seattle-zoning", stage: "ELIGIBILITY_FOOTPRINT", error: error instanceof Error ? error.message : String(error) });
        zoning = { ...context, footprintGap: "Seattle's zoning data could not be read for the proposed footprint" };
      }
    }
  }
  return evaluatePurchaseEligibility({ projectType: request.projectType, zoning, activeRules: await listActiveRulesForProject(db, request.projectType) });
}

/** Rebuild a ZoningFactValue from a built context (the lot share list is all the footprint merge needs). */
function lotFactFrom(context: ZoningContext): ZoningFactValue {
  return {
    zones: context.lotZones.map((z) => ({
      zoning: z.designation.raw,
      baseZone: z.designation.baseZone,
      shorelineDistrict: z.shorelineDistrict,
      historicDistrict: z.historicDistrict,
      ...(z.overlay ? { overlay: z.overlay } : {}),
      fractionOfParcel: z.fraction,
      designation: z.designation,
    })),
    sampledPointCount: 0,
    coveredFraction: context.lotGap ? 0 : 1,
  };
}

