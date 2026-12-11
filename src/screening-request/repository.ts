/**
 * ScreeningRequest persistence + Workflow 1 (Project Configuration, PC-1/PC-2). Owned by Project
 * Preflight Service conceptually - Parcel Resolution/Screening Request themselves are not
 * duplicated here (this module only orchestrates the shed/existing-property path, per
 * Application Design's ownership boundary).
 */

import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { screeningRequests, type ScreeningRequestRow } from "../db/schema.js";
import {
  ProjectType,
  projectDetailsSchemaFor,
  SUPPORTED_PROJECT_TYPES,
  ValidationState,
  VacantLandDetailsSchema,
  WorkflowType,
  type ProjectConfiguration,
  type VacantLandScreeningIntent,
} from "./types.js";
import { isVacantLandPersistenceWriteEnabled } from "./authorization.js";
import { validateAtBoundary } from "../shared/validation.js";

export async function createDraftScreeningRequest(db: Db, confirmedParcelId: string, projectType: string): Promise<ScreeningRequestRow> {
  const [row] = await db
    .insert(screeningRequests)
    .values({
      workflowType: WorkflowType.EXISTING_PROPERTY,
      confirmedParcelId,
      projectType,
      projectDetails: {},
      validationState: ValidationState.DRAFT,
    })
    .returning();
  if (!row) throw new Error("Failed to create ScreeningRequest.");
  return row;
}

export type CreateVacantLandResult =
  | { outcome: "CREATED"; row: ScreeningRequestRow }
  | { outcome: "PERSISTENCE_WRITE_DISABLED" }
  | { outcome: "INVALID"; issues: string[] };

/** Unit 5, BR-U5-6/Workflow U5-1 - a VacantLandScreeningRequest is created complete: there is no
 * Project Configuration/DETAILS step to follow (VL-1's own explicit acceptance criterion), so
 * `screeningIntent` at creation time is the entire input, and `validationState` is set VALID
 * immediately, not DRAFT. **Gated by `isVacantLandPersistenceWriteEnabled()` (Code Generation Part
 * 1, Step 9b, NFR Design's corrected PERSISTENCE-WRITE ACTIVATE phase)** - structurally separate
 * from `isVacantLandScreeningCoverageReady()`'s own, later, commercial-readiness decision; this
 * gate is refused here, at the persistence layer, even if a caller reaches this function directly. */
export async function createVacantLandScreeningRequest(db: Db, confirmedParcelId: string, screeningIntentInput: unknown): Promise<CreateVacantLandResult> {
  if (!isVacantLandPersistenceWriteEnabled()) {
    return { outcome: "PERSISTENCE_WRITE_DISABLED" };
  }
  const validated = validateAtBoundary(VacantLandDetailsSchema, { screeningIntent: screeningIntentInput });
  if (validated.outcome === "INVALID") return { outcome: "INVALID", issues: validated.issues };

  const screeningIntent: VacantLandScreeningIntent = validated.data.screeningIntent;
  const [row] = await db
    .insert(screeningRequests)
    .values({
      workflowType: WorkflowType.VACANT_LAND,
      confirmedParcelId,
      screeningIntent,
      vacantLandDetails: { screeningIntent },
      validationState: ValidationState.VALID,
    })
    .returning();
  if (!row) throw new Error("Failed to create VacantLandScreeningRequest.");
  return { outcome: "CREATED", row };
}

export type UpdateResult =
  | { outcome: "VALID"; row: ScreeningRequestRow }
  | { outcome: "INVALID"; issues: string[] };

/** PC-2: server-side validation regardless of client-side checks. Rejects malformed/out-of-range
 * input with specific errors before validationState can become VALID. */
export async function updateProjectDetails(db: Db, screeningRequestId: string, projectDetails: unknown): Promise<UpdateResult> {
  const [existing] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, screeningRequestId));
  if (!existing) return { outcome: "INVALID", issues: ["Screening request not found."] };
  // Unit 5: a VACANT_LAND request has no projectType/projectDetails at all (BR-U5-1) - this
  // function is EXISTING_PROPERTY-only (Project Configuration has no vacant-land equivalent step).
  if (existing.workflowType !== WorkflowType.EXISTING_PROPERTY || !existing.projectType || !SUPPORTED_PROJECT_TYPES.has(existing.projectType)) {
    return { outcome: "INVALID", issues: [`Project type "${existing.projectType}" is not currently supported.`] };
  }
  if (existing.snapshot) {
    return { outcome: "INVALID", issues: ["This screening request has already been authorized for generation and is now immutable."] };
  }

  const schema = projectDetailsSchemaFor(existing.projectType);
  const validated = validateAtBoundary(schema, projectDetails);
  if (validated.outcome === "INVALID") return { outcome: "INVALID", issues: validated.issues };

  const isComplete = isConfigurationComplete(validated.data);
  const [row] = await db
    .update(screeningRequests)
    .set({ projectDetails: validated.data, validationState: isComplete ? ValidationState.VALID : ValidationState.DRAFT, updatedAt: sql`now()` })
    // Atomic with the purchase lock: a request whose snapshot was taken between the read above and this write is not edited.
    .where(and(eq(screeningRequests.id, screeningRequestId), isNull(screeningRequests.snapshot)))
    .returning();
  if (!row) return { outcome: "INVALID", issues: ["This screening request has already been authorized for generation and is now immutable."] };
  return { outcome: "VALID", row };
}

/** A configuration is ready for authorization once the pieces the pipeline actually needs are
 * present - dimensions plus a placement (map-based footprint+role, or the internal/testing
 * manual fallback). */
function isConfigurationComplete(config: ProjectConfiguration): boolean {
  // The whole-property report has no project details: the (empty) configuration is the whole request.
  if (Object.keys(config).length === 0) return true;
  // Units 7-8 - a fence or deck has no map placement; its schema's required fields (height,
  // locations, slope and wall answers) are the whole configuration, so a schema-valid fence is complete.
  if ("locations" in config || "setbackLocations" in config) return true;
  // Unit 11 - an ADU is evaluated against measured distances, so it needs both the map placement and the
  // customer's lot-line roles (a footprint alone cannot be measured against the right lines).
  if ("aduType" in config) {
    if (config.aduType === "ATTACHED_TO_HOUSE") return true; // declared only, like a fence or deck: nothing is placed
    if (config.aduType === "CONVERSION_EXISTING") return config.convertedStructure !== undefined && config.lotLineRoleAssignment !== undefined;
    return config.proposedPlacement !== undefined && config.lotLineRoleAssignment !== undefined;
  }
  const hasDimensions = config.widthFt > 0 && config.depthFt > 0 && config.heightFt > 0;
  const hasPlacement = config.proposedPlacement !== undefined;
  return hasDimensions && hasPlacement;
}

export async function getScreeningRequest(db: Db, id: string): Promise<ScreeningRequestRow | undefined> {
  const [row] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, id));
  return row;
}
