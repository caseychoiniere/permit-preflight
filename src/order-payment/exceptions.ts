/**
 * Durable payment exception handling (founder-authorized 2026-12-11; scope: payment integrity and exception handling only - no pricing or refund-policy change).
 *
 * A captured payment that cannot confirm its order - the amount or currency differs from the order's, or it cannot be tied to an order at all - is never fulfilled as paid. It is
 * recorded here, durably and idempotently (one row per kind and payment). Then:
 *   - when the payment is UNAMBIGUOUSLY the order's own (its own Checkout Session, a payment present) it is refunded in full, automatically, with a stored idempotency key so submission,
 *     retry and reconciliation all converge on one refund; the order is then closed (EXPIRED) so the customer can start over;
 *   - anything ambiguous, any refund that fails or cannot be safely made, and any refund that stalls goes to the MANUAL queue, which is read-only visible (admin route, cron summary, logs) and
 *     resolved by a person (scripts/resolve-payment-exception.ts). Nothing unrelated or ambiguously associated is ever refunded automatically.
 * The cron backstop runs processPaymentExceptions every cycle and treats an exception that outlives its limit as a failed run, so a customer cannot be charged indefinitely unnoticed.
 */

import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type Stripe from "stripe";
import type { Db } from "../db/client.js";
import { orders, paymentExceptions, type PaymentExceptionRow } from "../db/schema.js";
import type { ResendClient } from "../email-delivery/resend-client.js";
import { logger } from "../shared/logger.js";
import type { StripeClient } from "./stripe-client.js";
import { OrderState } from "./types.js";

export const PaymentExceptionKind = {
  /** The order's own paid session, but the amount or currency is not the order's. Auto-refundable. */
  CAPTURE_MISMATCH: "CAPTURE_MISMATCH",
  /** A paid session that is not the order's own, names no known order, or has no payment to refund. Manual only. */
  CAPTURE_UNASSOCIATED: "CAPTURE_UNASSOCIATED",
  /** An order's refund failed or was canceled. Manual only. */
  REFUND_FAILED: "REFUND_FAILED",
  /** An order's refund has been pending far longer than a refund takes. Manual only. */
  REFUND_STUCK: "REFUND_STUCK",
} as const;
export type PaymentExceptionKind = (typeof PaymentExceptionKind)[keyof typeof PaymentExceptionKind];

export const PaymentExceptionState = { OPEN: "OPEN", REFUND_SUBMITTED: "REFUND_SUBMITTED", RESOLVED: "RESOLVED", MANUAL: "MANUAL" } as const;
export type PaymentExceptionState = (typeof PaymentExceptionState)[keyof typeof PaymentExceptionState];

/** After this many failed submissions the exception goes to a person. */
export const MAX_REFUND_ATTEMPTS = 5;
/** An unresolved exception older than this makes the cron run fail visibly (the customer has been out of pocket this long). */
export const EXCEPTION_ALERT_AFTER_MS = 24 * 60 * 60 * 1000;
/** A refund pending this long is a stuck refund (refunds normally settle within days; this is far past a webhook or retrieval gap). */
export const REFUND_STUCK_AFTER_MS = 24 * 60 * 60 * 1000;

/** A pool or a transaction (callers pass a transaction as `tx as unknown as Db`, the codebase's existing convention for the two drizzle driver types). */
type Executor = Db;

export interface RecordExceptionInput {
  kind: PaymentExceptionKind;
  reason: string;
  autoRefundable: boolean;
  orderId?: string;
  stripeCheckoutSessionId?: string;
  stripePaymentIntentId?: string;
  expectedAmountCents?: number;
  expectedCurrency?: string;
  paidAmountCents?: number;
  paidCurrency?: string;
  customerEmail?: string;
}

/** The identity an exception is unique by: the payment when there is one, else the session, else the order. */
export function exceptionSubjectKey(input: Pick<RecordExceptionInput, "stripePaymentIntentId" | "stripeCheckoutSessionId" | "orderId">): string {
  return input.stripePaymentIntentId ?? input.stripeCheckoutSessionId ?? input.orderId ?? "unknown";
}

/**
 * Records an exception once per (kind, payment). Idempotent and safe under concurrency (a unique index decides): the same payment seen by the webhook, the status read and the cron records one
 * row. Returns whether this call created it. Runs on a transaction or the pool alike.
 */
export async function recordPaymentException(executor: Executor, input: RecordExceptionInput): Promise<{ created: boolean }> {
  const subjectKey = exceptionSubjectKey(input);
  const [row] = await executor
    .insert(paymentExceptions)
    .values({
      kind: input.kind,
      state: input.autoRefundable ? PaymentExceptionState.OPEN : PaymentExceptionState.MANUAL,
      subjectKey,
      autoRefundable: input.autoRefundable,
      orderId: input.orderId ?? null,
      stripeCheckoutSessionId: input.stripeCheckoutSessionId ?? null,
      stripePaymentIntentId: input.stripePaymentIntentId ?? null,
      expectedAmountCents: input.expectedAmountCents ?? null,
      expectedCurrency: input.expectedCurrency ?? null,
      paidAmountCents: input.paidAmountCents ?? null,
      paidCurrency: input.paidCurrency ?? null,
      customerEmail: input.customerEmail ?? null,
      reason: input.reason,
      refundIdempotencyKey: randomUUID(),
    })
    .onConflictDoNothing()
    .returning({ id: paymentExceptions.id });
  if (row) logger.error("PAYMENT_EXCEPTION_RECORDED", { exceptionId: row.id, kind: input.kind, autoRefundable: input.autoRefundable, orderId: input.orderId, reason: input.reason });
  return { created: Boolean(row) };
}

/**
 * Whether a paid session that failed validation is unambiguously the order's own and safe to refund in full: it is the order's stored session, names the order, is paid, and carries a payment
 * with a positive captured amount. Pure.
 */
export function mismatchIsAutoRefundable(order: { id: string; stripeCheckoutSessionId?: string | null }, session: Stripe.Checkout.Session): boolean {
  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  return (
    order.stripeCheckoutSessionId === session.id &&
    (session.client_reference_id ?? session.metadata?.["orderId"]) === order.id &&
    session.payment_status === "paid" &&
    Boolean(paymentIntentId) &&
    typeof session.amount_total === "number" &&
    session.amount_total > 0 &&
    typeof session.currency === "string"
  );
}

export interface ProcessExceptionsSummary {
  refundsSubmitted: number;
  resolved: number;
  movedToManual: number;
  customersNotified: number;
  failures: number;
}

type ExceptionStripe = Pick<StripeClient, "createRefund" | "retrieveRefund" | "listRefundsForPayment">;

const touch = () => ({ updatedAt: sql`now()` });

async function toManual(db: Db, row: PaymentExceptionRow, why: string): Promise<void> {
  await db
    .update(paymentExceptions)
    .set({ state: PaymentExceptionState.MANUAL, lastError: why, ...touch() })
    .where(and(eq(paymentExceptions.id, row.id), inArray(paymentExceptions.state, [PaymentExceptionState.OPEN, PaymentExceptionState.REFUND_SUBMITTED])));
  logger.error("PAYMENT_EXCEPTION_NEEDS_ATTENTION", { exceptionId: row.id, kind: row.kind, orderId: row.orderId ?? undefined, reason: why });
}

/** Closes the order a refunded capture belonged to, so the customer can start a fresh checkout (conditional: only a PENDING order). */
async function closeOrder(db: Db, orderId: string | null, sessionId: string | null): Promise<void> {
  if (!orderId) return;
  // Only the PENDING order whose bound session is the one this payment belonged to.
  await db
    .update(orders)
    .set({ state: OrderState.EXPIRED, updatedAt: sql`now()` })
    .where(and(eq(orders.id, orderId), eq(orders.state, OrderState.PENDING), sessionId ? eq(orders.stripeCheckoutSessionId, sessionId) : sql`true`));
}

/** A refunded exception whose order is still PENDING (a crash between resolving and closing) is repaired here, every pass. */
async function repairResolvedExceptions(db: Db): Promise<void> {
  const rows = await db.select().from(paymentExceptions).where(and(eq(paymentExceptions.autoRefundable, true), eq(paymentExceptions.state, PaymentExceptionState.RESOLVED), isNotNull(paymentExceptions.stripeRefundId))).limit(100);
  for (const row of rows) await closeOrder(db, row.orderId, row.stripeCheckoutSessionId);
  // A "stuck" refund marker whose order has since been refunded settled itself: close the marker.
  await db.execute(sql`update payment_exceptions set state = 'RESOLVED', resolved_at = now(), updated_at = now(), resolution_note = 'The order was refunded.' where kind = 'REFUND_STUCK' and state <> 'RESOLVED' and order_id in (select id from orders where state = 'REFUNDED')`);
}

async function settle(db: Db, row: PaymentExceptionRow, refund: Stripe.Refund): Promise<"RESOLVED" | "MANUAL" | "PENDING"> {
  const piOk = (typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id) === row.stripePaymentIntentId;
  const sameCurrency = (refund.currency ?? "").toLowerCase() === (row.paidCurrency ?? "").toLowerCase();
  // Identity: the refund must be the one this exception recorded, or (before one is recorded) one tagged with this exception.
  const ownRefund = row.stripeRefundId ? refund.id === row.stripeRefundId : refund.metadata?.["exceptionId"] === row.id;
  if (!piOk || !sameCurrency || !ownRefund || refund.amount !== row.paidAmountCents) {
    await toManual(db, row, "Stripe's refund is not this exception's full refund of this payment");
    return "MANUAL";
  }
  if (refund.status === "succeeded") {
    // Resolved only by a write that holds the refund identity; the order is closed whether or not this call won the write (idempotent), so a crash between the two is repaired by the next pass.
    await db
      .update(paymentExceptions)
      .set({ state: PaymentExceptionState.RESOLVED, stripeRefundId: refund.id, resolvedAt: sql`now()`, resolutionNote: "Refunded in full automatically.", ...touch() })
      .where(and(eq(paymentExceptions.id, row.id), inArray(paymentExceptions.state, [PaymentExceptionState.OPEN, PaymentExceptionState.REFUND_SUBMITTED]), or(isNull(paymentExceptions.stripeRefundId), eq(paymentExceptions.stripeRefundId, refund.id))));
    await closeOrder(db, row.orderId, row.stripeCheckoutSessionId);
    logger.info("PAYMENT_EXCEPTION_RESOLVED", { exceptionId: row.id, kind: row.kind, orderId: row.orderId ?? undefined });
    return "RESOLVED";
  }
  if (refund.status === "failed" || refund.status === "canceled") {
    await toManual(db, row, `The refund ${refund.status}`);
    return "MANUAL";
  }
  return "PENDING";
}

function notificationFor(row: PaymentExceptionRow): { subject: string; text: string; html: string } | undefined {
  if (!row.orderId || !row.customerEmail || !row.autoRefundable) return undefined;
  const amount = row.paidAmountCents !== null && row.paidCurrency ? `${(row.paidAmountCents / 100).toFixed(2)} ${row.paidCurrency.toUpperCase()}` : "your payment";
  const text = `We received ${amount} for a Permit Preflight report, but the payment did not match the price of your order, so we did not process the order and have refunded the payment in full. Refunds usually reach your card within 5 to 10 business days. You can start a new order at any time. Order reference: ${row.orderId}.`;
  return { subject: "Your Permit Preflight payment was refunded", text, html: `<p>${text}</p>` };
}

/**
 * One pass over the exception queue. Idempotent: every step is conditional on the row's current state, the refund uses the row's stored key, and a repeated or concurrent pass converges.
 */
export async function processPaymentExceptions(db: Db, stripe: ExceptionStripe, resend?: Pick<ResendClient, "sendEmail">, options: { limit?: number } = {}): Promise<ProcessExceptionsSummary> {
  const summary: ProcessExceptionsSummary = { refundsSubmitted: 0, resolved: 0, movedToManual: 0, customersNotified: 0, failures: 0 };
  // Recording refund exceptions and repairing closed orders must never stop the refund loop below.
  try {
    await detectRefundExceptions(db);
    await repairResolvedExceptions(db);
  } catch (err) {
    summary.failures++;
    logger.error("RECONCILIATION_ITEM_FAILED", { check: "payment-exceptions-detect", reason: err instanceof Error ? err.message : "Unknown error." });
  }

  const rows = await db
    .select()
    .from(paymentExceptions)
    .where(and(eq(paymentExceptions.autoRefundable, true), inArray(paymentExceptions.state, [PaymentExceptionState.OPEN, PaymentExceptionState.REFUND_SUBMITTED])))
    .orderBy(asc(paymentExceptions.updatedAt))
    .limit(options.limit ?? 50);

  for (const row of rows) {
    try {
      if (row.state === PaymentExceptionState.REFUND_SUBMITTED && row.stripeRefundId) {
        const refund = await stripe.retrieveRefund(row.stripeRefundId);
        const outcome = await settle(db, row, refund);
        if (outcome === "RESOLVED") summary.resolved++;
        if (outcome === "MANUAL") summary.movedToManual++;
        // Still pending: go to the back of the queue, so a stalled refund cannot keep a later capture off the page.
        if (outcome === "PENDING") await db.update(paymentExceptions).set(touch()).where(eq(paymentExceptions.id, row.id));
        continue;
      }
      // OPEN: re-check that the refund is still safe and unambiguous, then submit it once (the stored key makes every retry the same refund).
      const [order] = row.orderId ? await db.select().from(orders).where(eq(orders.id, row.orderId)) : [];
      if (!order || order.state !== OrderState.PENDING || order.stripeCheckoutSessionId !== row.stripeCheckoutSessionId) {
        await toManual(db, row, "The order is no longer the pending order this payment belonged to");
        summary.movedToManual++;
        continue;
      }
      if (!row.stripePaymentIntentId || !row.paidAmountCents) {
        await toManual(db, row, "There is no payment to refund");
        summary.movedToManual++;
        continue;
      }
      const existing = await stripe.listRefundsForPayment(row.stripePaymentIntentId);
      // An incomplete history (the list is capped) cannot prove there is no other refund: it never authorizes a submission.
      if (existing.length >= 20) {
        await toManual(db, row, "The payment's refund history is too long to be sure no other refund exists");
        summary.movedToManual++;
        continue;
      }
      const ours = existing.find((r) => r.metadata?.["exceptionId"] === row.id);
      const other = existing.find((r) => r.metadata?.["exceptionId"] !== row.id && r.status !== "failed" && r.status !== "canceled");
      if (other) {
        await toManual(db, row, "The payment already has another refund; it is not refunded again automatically");
        summary.movedToManual++;
        continue;
      }
      if (ours && ours.status !== "failed" && ours.status !== "canceled") {
        // A refund of this exception already exists at Stripe (a lost response): reconcile from its identity instead of submitting another.
        const [adopted] = await db
          .update(paymentExceptions)
          .set({ state: PaymentExceptionState.REFUND_SUBMITTED, stripeRefundId: ours.id, ...touch() })
          .where(and(eq(paymentExceptions.id, row.id), eq(paymentExceptions.state, PaymentExceptionState.OPEN), isNull(paymentExceptions.stripeRefundId)))
          .returning({ id: paymentExceptions.id });
        if (adopted) {
          summary.refundsSubmitted++;
          const outcome = await settle(db, { ...row, stripeRefundId: ours.id }, ours);
          if (outcome === "RESOLVED") summary.resolved++;
          if (outcome === "MANUAL") summary.movedToManual++;
        }
        continue;
      }
      let refund: Stripe.Refund;
      try {
        refund = await stripe.createRefund(row.stripePaymentIntentId, row.refundIdempotencyKey, { amountCents: row.paidAmountCents, exceptionId: row.id, orderId: row.orderId ?? undefined });
      } catch (err) {
        const attempts = row.attempts + 1;
        const permanent = (err as { type?: string }).type === "StripeIdempotencyError" || (err as { type?: string }).type === "StripeInvalidRequestError";
        await db.update(paymentExceptions).set({ attempts, lastError: err instanceof Error ? err.message.slice(0, 300) : "refund failed", ...touch() }).where(eq(paymentExceptions.id, row.id));
        if (permanent || attempts >= MAX_REFUND_ATTEMPTS) {
          await toManual(db, { ...row, attempts }, permanent ? "Stripe refused the refund request" : `The refund could not be submitted after ${attempts} attempts`);
          summary.movedToManual++;
        } else summary.failures++;
        continue;
      }
      const [recorded] = await db
        .update(paymentExceptions)
        .set({ state: PaymentExceptionState.REFUND_SUBMITTED, stripeRefundId: refund.id, attempts: row.attempts + 1, lastError: null, ...touch() })
        .where(and(eq(paymentExceptions.id, row.id), eq(paymentExceptions.state, PaymentExceptionState.OPEN), or(isNull(paymentExceptions.stripeRefundId), eq(paymentExceptions.stripeRefundId, refund.id))))
        .returning({ id: paymentExceptions.id });
      if (recorded) {
        summary.refundsSubmitted++;
        logger.info("PAYMENT_EXCEPTION_REFUND_SUBMITTED", { exceptionId: row.id, orderId: row.orderId ?? undefined });
      }
      const outcome = await settle(db, { ...row, stripeRefundId: refund.id }, refund);
      if (outcome === "RESOLVED") summary.resolved++;
      if (outcome === "MANUAL") summary.movedToManual++;
    } catch (err) {
      summary.failures++;
      logger.error("RECONCILIATION_ITEM_FAILED", { check: "payment-exceptions", id: row.id, reason: err instanceof Error ? err.message : "Unknown error." });
    }
  }

  if (resend) summary.customersNotified = await notifyCustomers(db, resend);
  return summary;
}

/** Orders whose refund failed or has stalled become manual-queue entries (once each, by the unique key). */
async function detectRefundExceptions(db: Db): Promise<void> {
  const failed = await db.select().from(orders).where(eq(orders.state, OrderState.REFUND_FAILED));
  for (const o of failed) {
    await recordPaymentException(db, { kind: PaymentExceptionKind.REFUND_FAILED, reason: "The order's refund failed or was canceled at Stripe", autoRefundable: false, orderId: o.id, stripePaymentIntentId: o.stripePaymentIntentId ?? undefined, stripeCheckoutSessionId: o.stripeCheckoutSessionId ?? undefined, expectedAmountCents: o.priceCents, expectedCurrency: o.currency, customerEmail: o.customerEmail ?? undefined });
  }
  const stuck = await db.select().from(orders).where(and(eq(orders.state, OrderState.REFUND_PENDING), lt(orders.refundRequestedAt, new Date(Date.now() - REFUND_STUCK_AFTER_MS))));
  for (const o of stuck) {
    await recordPaymentException(db, { kind: PaymentExceptionKind.REFUND_STUCK, reason: "The order's refund has been pending longer than a refund normally takes", autoRefundable: false, orderId: o.id, stripePaymentIntentId: o.stripePaymentIntentId ?? undefined, stripeCheckoutSessionId: o.stripeCheckoutSessionId ?? undefined, expectedAmountCents: o.priceCents, expectedCurrency: o.currency, customerEmail: o.customerEmail ?? undefined });
  }
}

/**
 * Tells the customer, once, when the refund has SUCCEEDED (never while it is merely requested: a pending refund can still fail) and the payment and customer are reliably identified (an
 * auto-refundable exception has the order's own verified session and email). The send happens first and the "notified" mark after it, so a crash between the two can cause a repeat of an informational
 * email, never a permanently lost notice; the mark is conditional so overlapping passes mark once.
 */
async function notifyCustomers(db: Db, resend: Pick<ResendClient, "sendEmail">): Promise<number> {
  const rows = await db
    .select()
    .from(paymentExceptions)
    .where(and(isNull(paymentExceptions.customerNotifiedAt), eq(paymentExceptions.autoRefundable, true), eq(paymentExceptions.state, PaymentExceptionState.RESOLVED), isNotNull(paymentExceptions.stripeRefundId)))
    .limit(25);
  let sent = 0;
  for (const row of rows) {
    const message = notificationFor(row);
    if (!message) continue;
    const result = await resend.sendEmail({ to: row.customerEmail!, ...message }).catch(() => ({ outcome: "FAILED" as const }));
    if (result.outcome !== "SENT") continue;
    const [marked] = await db.update(paymentExceptions).set({ customerNotifiedAt: sql`now()` }).where(and(eq(paymentExceptions.id, row.id), isNull(paymentExceptions.customerNotifiedAt))).returning({ id: paymentExceptions.id });
    if (marked) sent++;
  }
  return sent;
}

export interface ExceptionVisibility {
  open: number;
  refundSubmitted: number;
  manual: number;
  resolved: number;
  /** Unresolved exceptions older than EXCEPTION_ALERT_AFTER_MS: a customer has been out of pocket this long. */
  overdue: number;
  oldestUnresolvedAgeMs: number | null;
}

export async function paymentExceptionVisibility(db: Db, now: number = Date.now()): Promise<ExceptionVisibility> {
  const rows = await db.select({ state: paymentExceptions.state, detectedAt: paymentExceptions.detectedAt }).from(paymentExceptions);
  const unresolved = rows.filter((r) => r.state !== PaymentExceptionState.RESOLVED);
  const ages = unresolved.map((r) => now - r.detectedAt.getTime());
  return {
    open: rows.filter((r) => r.state === PaymentExceptionState.OPEN).length,
    refundSubmitted: rows.filter((r) => r.state === PaymentExceptionState.REFUND_SUBMITTED).length,
    manual: rows.filter((r) => r.state === PaymentExceptionState.MANUAL).length,
    resolved: rows.filter((r) => r.state === PaymentExceptionState.RESOLVED).length,
    overdue: ages.filter((a) => a > EXCEPTION_ALERT_AFTER_MS).length,
    oldestUnresolvedAgeMs: ages.length > 0 ? Math.max(...ages) : null,
  };
}

/** The unresolved queue, oldest first (what the admin route and the operator read). */
export async function listUnresolvedPaymentExceptions(db: Db, limit = 200): Promise<PaymentExceptionRow[]> {
  return db.select().from(paymentExceptions).where(inArray(paymentExceptions.state, [PaymentExceptionState.OPEN, PaymentExceptionState.REFUND_SUBMITTED, PaymentExceptionState.MANUAL])).orderBy(asc(paymentExceptions.detectedAt)).limit(limit);
}

/** A person closes a manual exception, with a note saying what was done. Only an unresolved exception can be resolved; the note is required. */
export async function resolvePaymentExceptionManually(db: Db, exceptionId: string, note: string): Promise<boolean> {
  if (note.trim().length < 5) throw new Error("A resolution note is required.");
  const [row] = await db
    .update(paymentExceptions)
    .set({ state: PaymentExceptionState.RESOLVED, resolutionNote: note.trim(), resolvedAt: sql`now()`, ...touch() })
    .where(and(eq(paymentExceptions.id, exceptionId), inArray(paymentExceptions.state, [PaymentExceptionState.OPEN, PaymentExceptionState.REFUND_SUBMITTED, PaymentExceptionState.MANUAL])))
    .returning({ id: paymentExceptions.id });
  return Boolean(row);
}
