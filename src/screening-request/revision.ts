/**
 * The configuration REVISION a customer reviews and buys (founder-authorized 2026-12-11, "revision-bound checkout"). A revision is a deterministic digest of exactly what a purchase fixes:
 * the purchase-snapshot content (the same shape lockPurchaseSnapshot stores) and the purchase terms (price and currency). Two requests, tabs or retries have the same revision if and only if
 * they would buy the same report for the same price. It is computed on the server from stored data, never trusted from a client; the client only echoes back the one it was shown.
 *
 *   review (API returns the revision) -> checkout (client echoes it; server compares with the current one)
 *     -> snapshot lock (built only from content that has that revision) -> order (stores it) -> Stripe session (metadata) -> generation (checks order, snapshot and terms still agree).
 */

import { createHash } from "node:crypto";
import type { ScreeningRequestRow } from "../db/schema.js";
import { hydrateScreeningRequestRow } from "./hydrate.js";
import type { ExistingPropertyScreeningRequestSnapshot, VacantLandScreeningRequestSnapshot } from "./types.js";
import { WorkflowType } from "./types.js";

export type PurchaseSnapshot = ExistingPropertyScreeningRequestSnapshot | VacantLandScreeningRequestSnapshot;
export interface PurchaseTerms {
  priceCents: number;
  currency: string;
}

/** JSON with object keys sorted at every level, so equal content always serializes identically. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** The snapshot a row would be locked as (hydrated and validated, never cast), or the reasons it cannot be. */
export function snapshotFromRow(row: ScreeningRequestRow): { outcome: "OK"; snapshot: PurchaseSnapshot } | { outcome: "INVALID"; issues: string[] } {
  const hydrated = hydrateScreeningRequestRow(row);
  if (hydrated.outcome === "INVALID") return { outcome: "INVALID", issues: hydrated.issues };
  const v = hydrated.value;
  const snapshot: PurchaseSnapshot =
    v.workflowType === WorkflowType.VACANT_LAND
      ? { workflowType: WorkflowType.VACANT_LAND, confirmedParcelId: v.confirmedParcelId, screeningIntent: v.screeningIntent, vacantLandDetails: v.vacantLandDetails }
      : { workflowType: WorkflowType.EXISTING_PROPERTY, confirmedParcelId: v.confirmedParcelId, projectType: v.projectType, projectDetails: v.projectDetails };
  return { outcome: "OK", snapshot };
}

/** The revision of a snapshot under given terms. */
export function configurationRevision(snapshot: unknown, terms: PurchaseTerms): string {
  return createHash("sha256").update(canonicalJson({ snapshot, terms: { priceCents: terms.priceCents, currency: terms.currency.toLowerCase() } })).digest("hex").slice(0, 32);
}

/**
 * The revision a request currently has: of its stored snapshot when the purchase lock has been taken (that is what would be bought), else of the snapshot it would be locked as. Undefined when the
 * request cannot yet be purchased (its stored shape does not validate).
 */
export function currentRevision(row: ScreeningRequestRow, terms: PurchaseTerms): string | undefined {
  if (row.snapshot) return configurationRevision(row.snapshot, terms);
  const derived = snapshotFromRow(row);
  return derived.outcome === "OK" ? configurationRevision(derived.snapshot, terms) : undefined;
}
