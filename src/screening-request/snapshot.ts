/**
 * The purchase lock (BR-U2B-16): the immutable snapshot of a screening request that a payment buys and a report is generated from.
 *
 * Two callers could previously take it (checkout and the internal authorization path), each as "read the row, and if it has no snapshot, write one". Two concurrent
 * callers, or an edit landing between the read and the write, could therefore leave a snapshot that is not what the customer last saw, or let the second writer replace
 * the first. It is now first-write-wins and tied to the row it was derived from:
 *   - the write happens only WHERE snapshot IS NULL, so a snapshot, once taken, is never replaced;
 *   - the write also requires the row's content to equal the content it was built from (every snapshot field, compared exactly), so a snapshot is never built from content that an edit has
 *     since changed. When the row did change, it is read again and the snapshot rebuilt from the new content (bounded attempts);
 *   - updateProjectDetails refuses to edit a row whose snapshot is set, in the same conditional UPDATE (screening-request/repository.ts), so there is no edit after the lock.
 * Whichever caller loses simply uses the winner's snapshot.
 */

import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { screeningRequests, type ScreeningRequestRow } from "../db/schema.js";
import { configurationRevision, snapshotFromRow, type PurchaseTerms } from "./revision.js";

export type LockSnapshotResult =
  /** The request has its snapshot: this call took it, or another call already had. */
  | { outcome: "LOCKED"; tookIt: boolean }
  /** What is stored for the request does not have the shape a snapshot requires. Nothing was written. */
  | { outcome: "INVALID_PERSISTED_SHAPE"; issues: string[] }
  | { outcome: "NOT_FOUND" }
  /** The content that would be (or was) locked is not the revision the customer reviewed. Nothing was written (or the existing snapshot is a different revision). `currentRevision` is what to review next. */
  | { outcome: "STALE_REVISION"; currentRevision: string }
  /** The request kept changing under every attempt. Nothing was written; the caller may try again. */
  | { outcome: "CONTENDED" };

const MAX_ATTEMPTS = 3;

export async function lockPurchaseSnapshot(db: Db, screeningRequestId: string, options: { takenAt?: Date; initial?: ScreeningRequestRow; reviewed?: { revision: string; terms: PurchaseTerms } } = {}): Promise<LockSnapshotResult> {
  let request = options.initial;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (!request || attempt > 0) {
      const [row] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, screeningRequestId));
      request = row;
    }
    if (!request) return { outcome: "NOT_FOUND" };
    if (request.snapshot) {
      // Already locked: it is purchasable only as the revision that was reviewed.
      if (options.reviewed) {
        const existing = configurationRevision(request.snapshot, options.reviewed.terms);
        if (existing !== options.reviewed.revision) return { outcome: "STALE_REVISION", currentRevision: existing };
      }
      return { outcome: "LOCKED", tookIt: false };
    }

    const derived = snapshotFromRow(request);
    if (derived.outcome === "INVALID") return { outcome: "INVALID_PERSISTED_SHAPE", issues: derived.issues };
    const snapshot = derived.snapshot;
    // The snapshot is built only from content that IS the reviewed revision: if the row changed since the customer reviewed it, nothing is written and they must review the current one.
    if (options.reviewed) {
      const candidate = configurationRevision(snapshot, options.reviewed.terms);
      if (candidate !== options.reviewed.revision) return { outcome: "STALE_REVISION", currentRevision: candidate };
    }

    const [won] = await db
      .update(screeningRequests)
      .set({ snapshot, snapshotTakenAt: options.takenAt ?? sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          eq(screeningRequests.id, screeningRequestId),
          isNull(screeningRequests.snapshot),
          // The snapshot is built from exactly the content the row still holds: every field the snapshot is made of is compared (not a timestamp, which two edits in one millisecond could share).
          eq(screeningRequests.workflowType, request.workflowType),
          eq(screeningRequests.confirmedParcelId, request.confirmedParcelId),
          request.projectType == null ? isNull(screeningRequests.projectType) : eq(screeningRequests.projectType, request.projectType),
          request.screeningIntent == null ? isNull(screeningRequests.screeningIntent) : eq(screeningRequests.screeningIntent, request.screeningIntent),
          request.projectDetails == null ? isNull(screeningRequests.projectDetails) : sql`${screeningRequests.projectDetails} = ${JSON.stringify(request.projectDetails)}::jsonb`,
          request.vacantLandDetails == null ? isNull(screeningRequests.vacantLandDetails) : sql`${screeningRequests.vacantLandDetails} = ${JSON.stringify(request.vacantLandDetails)}::jsonb`
        )
      )
      .returning({ id: screeningRequests.id });
    if (won) return { outcome: "LOCKED", tookIt: true };
    // Lost: either another call took the snapshot (the next pass sees it) or the row was edited (the next pass rebuilds from the new content).
  }
  return { outcome: "CONTENDED" };
}
