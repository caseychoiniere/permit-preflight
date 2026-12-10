/**
 * Product analytics (2026-12): a lightweight internal event log, so product decisions (where customers drop off, which projects and zones are wanted, how often a zone is
 * not yet supported) rest on counts instead of guesses. Internal table, no third-party provider: adding one would be a privacy decision of its own.
 *
 * Privacy by construction: an event is a NAME plus three coarse dimensions drawn from fixed lists. There is no field that could hold an address, parcel id, email, order
 * id, IP address or user agent, and anything outside the allowlists is dropped, not stored. Writes are server-side and best-effort: this module never throws, and an
 * analytics failure can never affect a customer flow.
 */

import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { productEvents } from "../db/schema.js";
import type { Db } from "../db/client.js";
import { parseZoningDesignation } from "../zoning/designation.js";
import type { PurchaseEligibility } from "../zoning/eligibility.js";
import { logger } from "../shared/logger.js";

export const PRODUCT_EVENT_NAMES = [
  "parcel_search",
  "parcel_found",
  "project_type_selected",
  "property_potential_started",
  "checkout_started",
  "checkout_completed",
  "report_ready",
  "report_pdf_downloaded",
] as const;
export type ProductEventName = (typeof PRODUCT_EVENT_NAMES)[number];

const PROJECT_TYPES = ["shed", "garage", "fence", "deck", "adu", "property-potential"] as const;
const ZONE_FAMILIES = ["NR", "LR", "MR", "HR", "NC", "C", "SM", "DOWNTOWN", "INDUSTRIAL", "MASTER_PLANNED", "UNKNOWN", "MIXED"] as const;
const COVERAGE = ["supported", "unsupported", "not_applicable", "unresolved"] as const;
export type EventCoverage = (typeof COVERAGE)[number];

export interface ProductEventInput {
  event: ProductEventName;
  projectType?: string | null;
  zoneFamily?: string | null;
  coverage?: string | null;
}

export interface SanitizedProductEvent {
  event: ProductEventName;
  projectType: string | null;
  zoneFamily: string | null;
  coverage: string | null;
}

const oneOf = (list: readonly string[], v: unknown): string | null => (typeof v === "string" && list.includes(v) ? v : null);

/** Only allowlisted values survive; an unknown event name is rejected outright. Exported for tests. */
export function sanitizeProductEvent(input: ProductEventInput): SanitizedProductEvent | undefined {
  const event = oneOf(PRODUCT_EVENT_NAMES, input.event) as ProductEventName | null;
  if (!event) return undefined;
  return { event, projectType: oneOf(PROJECT_TYPES, input.projectType), zoneFamily: oneOf(ZONE_FAMILIES, input.zoneFamily), coverage: oneOf(COVERAGE, input.coverage) };
}

/** The normalized zoning family of a set of designations as published ("LR1 (M)" -> LR); MIXED when a split lot spans several families. */
export function zoneFamilyFromLabels(labels: string[]): string | null {
  const families = new Set(labels.map((l) => parseZoningDesignation(l).family));
  if (families.size === 0) return null;
  return families.size > 1 ? "MIXED" : [...families][0]!;
}

/** supported | unsupported | not_applicable | unresolved, from the purchase-eligibility answer. */
export function coverageFromEligibility(e: PurchaseEligibility): EventCoverage {
  if (e.eligible) return "supported";
  if (e.code === "NOT_APPLICABLE_TO_ZONE") return "not_applicable";
  if (e.code === "ZONING_UNAVAILABLE" || e.code === "ZONING_UNRESOLVED" || e.code === "PROPERTY_USE_UNAVAILABLE") return "unresolved";
  return "unsupported";
}

type Inserter = Pick<Db, "insert">;

/** The longest an analytics write may hold up a customer flow. Past it the flow carries on and the event is lost: a count is never worth a delay. */
export const ANALYTICS_BUDGET_MS = 1000;

/** Best-effort write that never throws and never waits longer than the budget (a stalled or locked table delays nothing). */
export async function recordProductEvent(db: Inserter, input: ProductEventInput): Promise<void> {
  const clean = sanitizeProductEvent(input);
  if (!clean) return;
  const write = Promise.resolve()
    .then(() => db.insert(productEvents).values(clean))
    .then(() => undefined)
    .catch((err: unknown) => {
      logger.warn("PRODUCT_EVENT_FAILED", { event: clean.event, reason: err instanceof Error ? err.message : "Unknown error." });
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      logger.warn("PRODUCT_EVENT_FAILED", { event: clean.event, reason: "Timed out." });
      resolve();
    }, ANALYTICS_BUDGET_MS);
  });
  try {
    await Promise.race([write, budget]);
  } finally {
    clearTimeout(timer);
  }
}

type TransactionRunner = Inserter & { execute: (query: SQL) => Promise<unknown> };

/**
 * Inside a transaction that must not be affected by analytics (the payment confirmation): the insert runs in its own savepoint, so a failure rolls back only the
 * event and never the surrounding work. The event commits or not together with the transaction, so it is recorded exactly once per real state change.
 * The savepoint also bounds how long the insert may wait for a lock or run (the budget above), then puts the transaction's own timeouts back: a locked table can
 * cost the event, never the payment. (A failed insert rolls the settings back with the savepoint.)
 */
export async function recordProductEventInTransaction(tx: { transaction: (fn: (t: TransactionRunner) => Promise<void>) => Promise<unknown> }, input: ProductEventInput): Promise<void> {
  const clean = sanitizeProductEvent(input);
  if (!clean) return;
  try {
    await tx.transaction(async (t) => {
      const before = (await t.execute(sql`select current_setting('lock_timeout') as lock, current_setting('statement_timeout') as statement`)) as { rows?: { lock?: string; statement?: string }[] };
      const previous = before.rows?.[0];
      const limit = `${ANALYTICS_BUDGET_MS}ms`;
      await t.execute(sql`select set_config('lock_timeout', ${limit}, true), set_config('statement_timeout', ${limit}, true)`);
      await t.insert(productEvents).values(clean);
      await t.execute(sql`select set_config('lock_timeout', ${previous?.lock ?? "0"}, true), set_config('statement_timeout', ${previous?.statement ?? "0"}, true)`);
    });
  } catch (err) {
    logger.warn("PRODUCT_EVENT_FAILED", { event: clean.event, reason: err instanceof Error ? err.message : "Unknown error." });
  }
}
