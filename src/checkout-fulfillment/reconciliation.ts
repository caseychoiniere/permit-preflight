/**
 * Cron reconciliation backstop (Infrastructure Design's Execution Model, "The Cron backstop"
 * section). Workflow durability covers crashes AFTER a workflow has started - it does not cover
 * the one hop before that: the `start()` call itself failing, timing out, or its response being
 * lost. This module inspects durable DATABASE state only, never whether a Workflow run exists
 * (Workflow-Start Idempotency correction, 2026-08-24) - every check below is a conditional
 * DB read followed by an ordinary re-`start()`, safe under overlapping/repeated Cron invocations
 * for the same reason the underlying claims are (a conditional DB action, not a flag Cron tracks
 * itself).
 */

import { eq, and, asc, isNotNull, isNull, inArray, sql } from "drizzle-orm";
import { start } from "workflow/api";
import type { Db } from "../db/client.js";
import { getDb } from "../db/client.js";
import { orders, reportGenerationJobs, evidenceReportArtifacts, reportAccessCredentials } from "../db/schema.js";
import {
  listStuckQueuedJobIds,
  listInProgressJobIds,
  reclaimStaleJob,
  DEFAULT_STALE_IN_PROGRESS_RECLAIM_THRESHOLD_MS,
  ReportGenerationJobState,
} from "../report-generation-job/repository.js";
import { listOrdersNeedingRefundResubmission, listRefundsAwaitingConfirmation, listStalePendingOrders, markPendingOrderChecked, reconcileOrderWithStripe, reconcileRefundWithStripe, type WebhookFollowUpWorkflow } from "../order-payment/repository.js";
import { createStripeClient, type StripeClient } from "../order-payment/stripe-client.js";
import { listStaleGuestDeliveries, deliverGuestReportAccess } from "../report-access/repository.js";
import { createResendClient, type ResendClient } from "../email-delivery/resend-client.js";
import { OrderState, RefundReason } from "../order-payment/types.js";
import { paymentExceptionVisibility, processPaymentExceptions } from "../order-payment/exceptions.js";
// No ".js" suffix on these two imports specifically (unlike this codebase's usual convention) -
// the Workflow SDK's build-time workflow-discovery scanner does its own module resolution,
// separate from webpack/Next's, and does not follow the ".js"-pointing-at-".ts" remapping this
// app's custom next.config.mjs extensionAlias sets up for webpack. Confirmed empirically: with the
// ".js" suffix, `next build`'s workflow manifest registered 0 workflows; without it, both
// workflows and every step were discovered correctly (see the Code Generation README).
import { reportGenerationWorkflow } from "../workflows/report-generation-workflow";
import { processRefundWorkflow } from "../workflows/refund-workflow";
import { startFollowUpWorkflow } from "./follow-up";
import { logger } from "../shared/logger.js";

export interface ReconciliationSummary {
  restartedQueuedJobs: number;
  refundsStartedForFailedGeneration: number;
  resumedStaleRefunds: number;
  redeliveredGuestReports: number;
  reclaimedStaleInProgressJobs: number;
  /** Orders Stripe reports paid whose webhook never confirmed them (check 6). */
  confirmedMissedPayments: number;
  /** Orders whose Checkout Session Stripe reports expired unpaid (check 6). */
  expiredAbandonedOrders: number;
  /** Submitted refunds whose outcome Stripe reported and the webhook never delivered (check 7). */
  settledRefunds: number;
  /** Jobs left unfinished although their report had been saved, completed from that report (check 8). */
  completedJobsFromSavedReport: number;
  /** Paid, completed reports whose delivery was never attempted, delivered now (check 9). */
  deliveredNeverAttempted: number;
  /** Payment exceptions (captured payments that did not match their order, failed or stalled refunds): refunds submitted/settled this run and what is still waiting. */
  paymentExceptionRefundsSubmitted: number;
  paymentExceptionsResolved: number;
  paymentExceptionsOpen: number;
  paymentExceptionsManual: number;
  /** Unresolved payment exceptions older than 24 hours - a customer out of pocket this long makes the run fail visibly. */
  paymentExceptionsOverdue: number;
  /** Checks or items that failed this run. The other checks still ran; a non-empty list makes the cron response an error so the failure is visible. */
  failures: string[];
}

/** A webhook normally lands within seconds; two minutes without one is a miss. No maximum age: a paid Checkout Session is recoverable however old, and the pending set drains (paid -> PAID, expired -> EXPIRED). */
export const STALE_PENDING_ORDER_MIN_AGE_MS = 2 * 60 * 1000;
export const STALE_PENDING_ORDER_BATCH = 50;

/**
 * Check 6 (2026-10-12, launch-blocking checkout defect): PENDING Orders past the webhook grace period are asked about at Stripe, least-recently-checked first so a
 * large unresolved backlog cannot starve later orders (each checked-and-unresolved order goes to the back of the queue). A paid session is confirmed by the same
 * transaction the webhook runs (so the fulfillment workflow starts exactly once whichever path gets there first); an expired one is closed out. Injectable for tests.
 */
export async function reconcileStalePendingOrders(
  db: Db,
  stripeClient: Pick<StripeClient, "retrieveCheckoutSession">,
  startWorkflow: (work: WebhookFollowUpWorkflow) => Promise<void> = startFollowUpWorkflow,
  options: { minAgeMs?: number; limit?: number } = {}
): Promise<{ confirmed: number; expired: number; checked: number; failed: number }> {
  const stale = await listStalePendingOrders(db, options.minAgeMs ?? STALE_PENDING_ORDER_MIN_AGE_MS, options.limit ?? STALE_PENDING_ORDER_BATCH);
  let confirmed = 0;
  let expired = 0;
  let failed = 0;
  for (const order of stale) {
    // One order failing (a database or workflow-start error) must not stop the rest of the batch: every other paid customer is still waiting.
    try {
      const result = await reconcileOrderWithStripe(db, stripeClient, order);
      if (result.outcome === "CONFIRMED") {
        confirmed++;
        logger.info("PAYMENT_RECONCILIATION_ORDER_CONFIRMED", { orderId: order.id });
        if (result.startWorkflow) await startWorkflow(result.startWorkflow);
      } else if (result.outcome === "EXPIRED") {
        expired++;
      } else {
        await markPendingOrderChecked(db, order.id);
      }
    } catch (err) {
      failed++;
      logger.error("RECONCILIATION_ITEM_FAILED", { check: "pending-orders", orderId: order.id, reason: err instanceof Error ? err.message : "Unknown error." });
      await markPendingOrderChecked(db, order.id).catch(() => undefined);
    }
  }
  return { confirmed, expired, checked: stale.length, failed };
}

/**
 * Check 5 (Operations correction, 2026-08-25): `ReportGenerationJob` rows stranded `IN_PROGRESS`
 * far past any legitimate execution/retry window - closes the responsibility lost when Unit 2's
 * Railway poller (which had its own stale-`IN_PROGRESS` reclaim loop) was superseded by the
 * platform pivot; Unit 2B's Cron reconciliation had not ported it until this correction.
 *
 * `reclaimStaleJob` is the sole atomic authority here - it releases the job back to `QUEUED` only
 * if it is still `IN_PROGRESS` and its claim is older than `thresholdMs` (see that function's own
 * corrected docstring for exactly why `QUEUED`, not `IN_PROGRESS`). Only one of any number of
 * overlapping callers can ever win that conditional UPDATE for a given job; every other caller's
 * attempt affects zero rows and does nothing further for it in that cycle - repeated/overlapping
 * Cron invocations remain harmless, the same discipline as every other check in this module. The
 * replacement `start(reportGenerationWorkflow, [jobId])` is called ONLY by the winner, and that
 * fresh run's own first step (`claimJobStep` -> the existing, unmodified `claimQueuedJob`) must
 * still win the ordinary atomic `QUEUED -> IN_PROGRESS` claim before executing anything - reclaim
 * does not, by itself, bypass or replace that gate.
 *
 * `startWorkflow` is injectable so this can be tested without the real Vercel Workflow runtime
 * (calling the real `start()` on an untransformed import outside a Next.js/webpack build throws -
 * see `scripts/generate-prototype-report.ts`'s docstring for the same constraint encountered
 * elsewhere) - defaults to the real `start(reportGenerationWorkflow, [jobId])` in production.
 */
export async function reclaimStaleInProgressJobs(
  db: Db,
  thresholdMs: number = DEFAULT_STALE_IN_PROGRESS_RECLAIM_THRESHOLD_MS,
  startWorkflow: (jobId: string) => Promise<unknown> = (jobId) => start(reportGenerationWorkflow, [jobId]),
  onItemError?: (jobId: string, err: unknown) => void
): Promise<number> {
  const inProgressIds = await listInProgressJobIds(db);
  let reclaimedCount = 0;
  for (const jobId of inProgressIds) {
    // One job failing (a database or workflow-start error) must not stop the others from being reclaimed.
    try {
      const reclaimed = await reclaimStaleJob(db, jobId, thresholdMs);
      if (!reclaimed) continue; // Not actually stale yet, or another overlapping invocation already won it.
      await startWorkflow(jobId);
      reclaimedCount++;
    } catch (err) {
      onItemError?.(jobId, err);
      logger.error("RECONCILIATION_ITEM_FAILED", { check: "stale-in-progress-jobs", id: jobId, reason: err instanceof Error ? err.message : "Unknown error." });
    }
  }
  return reclaimedCount;
}

/** A paid report older than this whose delivery was never attempted is delivered by the backstop (the workflow's own delivery step normally runs within seconds). */
export const NEVER_ATTEMPTED_DELIVERY_GRACE_MS = 5 * 60 * 1000;
/** A job unfinished with its report already saved is completed only after this long, so the check never races the step that saves and then completes it. */
export const SAVED_REPORT_UNFINISHED_JOB_GRACE_MS = 2 * 60 * 1000;
export const REFUND_CONFIRMATION_MIN_AGE_MS = 5 * 60 * 1000;
export const RECONCILIATION_BATCH = 50;

/**
 * Check 8: a job still QUEUED/IN_PROGRESS although its report was already saved (the process died between saving the report and marking the job complete). Re-running it would
 * generate a second report and issue a second credential for one purchase; the saved report is the result, so the job is completed with it. Conditional on the job still being
 * unfinished, so overlapping runs are harmless.
 */
export async function completeJobsWithSavedReport(db: Db, graceMs: number = SAVED_REPORT_UNFINISHED_JOB_GRACE_MS, limit: number = RECONCILIATION_BATCH): Promise<{ completed: number; failed: number }> {
  const cutoff = new Date(Date.now() - graceMs);
  // One row per unfinished job: its earliest saved report (ties broken by id), so the result is deterministic and the batch limit counts jobs, not reports.
  const rows = await db.execute<{ job_id: string; artifact_id: string; generated_at: string }>(sql`
    select distinct on (j.id) j.id as job_id, a.id as artifact_id, a.generated_at as generated_at
    from ${reportGenerationJobs} j
    join ${evidenceReportArtifacts} a on a.report_generation_job_id = j.id
    where j.state in ('QUEUED', 'IN_PROGRESS') and j.evidence_report_artifact_id is null
    order by j.id, a.generated_at asc, a.id asc`);
  const candidates = (rows as unknown as { rows?: { job_id: string; artifact_id: string; generated_at: string }[] }).rows ?? (rows as unknown as { job_id: string; artifact_id: string; generated_at: string }[]);
  let completed = 0;
  let failed = 0;
  for (const row of candidates.slice(0, limit)) {
    if (new Date(row.generated_at) > cutoff) continue; // saved moments ago: the step that completes it may still be running
    try {
      const [done] = await db
        .update(reportGenerationJobs)
        .set({ state: ReportGenerationJobState.COMPLETE, evidenceReportArtifactId: row.artifact_id, updatedAt: sql`now()` })
        .where(and(eq(reportGenerationJobs.id, row.job_id), inArray(reportGenerationJobs.state, [ReportGenerationJobState.QUEUED, ReportGenerationJobState.IN_PROGRESS]), isNull(reportGenerationJobs.evidenceReportArtifactId)))
        .returning({ id: reportGenerationJobs.id });
      if (done) {
        completed++;
        logger.info("JOB_COMPLETED_FROM_PERSISTED_REPORT", { reportGenerationJobId: row.job_id, evidenceReportArtifactId: row.artifact_id });
      }
    } catch (err) {
      failed++;
      logger.error("RECONCILIATION_ITEM_FAILED", { check: "saved-report-unfinished-job", id: row.job_id, reason: err instanceof Error ? err.message : "Unknown error." });
    }
  }
  return { completed, failed };
}

/**
 * Check 9: a PAID order whose report is complete but whose delivery was never attempted - the process died after the job completed and before the delivery step ran, so no credential
 * is EMAIL_PENDING/EMAIL_FAILED for check 4 to find. A credential that carries a delivery status was attempted (rotating a credential records one), so only the absence of any such
 * active credential qualifies. The customer must have an email on the order; refunded or otherwise unpaid orders are not delivered to.
 */
export async function listPaidReportsNeverDelivered(db: Db, graceMs: number = NEVER_ATTEMPTED_DELIVERY_GRACE_MS, limit: number = RECONCILIATION_BATCH) {
  const cutoff = new Date(Date.now() - graceMs);
  return db
    .select({ orderId: orders.id, customerEmail: orders.customerEmail, reportArtifactId: evidenceReportArtifacts.id })
    .from(reportGenerationJobs)
    // The order that AUTHORIZED the job (its generation authorization names it), still PAID - never another attempt for the same request.
    .innerJoin(orders, and(sql`${orders.id}::text = ${reportGenerationJobs.generationAuthorization} ->> 'orderId'`, eq(orders.state, OrderState.PAID), isNotNull(orders.paidAt)))
    .innerJoin(evidenceReportArtifacts, eq(evidenceReportArtifacts.id, reportGenerationJobs.evidenceReportArtifactId))
    .where(
      and(
        eq(reportGenerationJobs.state, ReportGenerationJobState.COMPLETE),
        sql`${reportGenerationJobs.generationAuthorization} ->> 'type' = 'VERIFIED_PAYMENT'`,
        isNotNull(orders.customerEmail),
        sql`${reportGenerationJobs.updatedAt} <= ${cutoff}`,
        sql`not exists (select 1 from ${reportAccessCredentials} where ${reportAccessCredentials.reportArtifactId} = ${evidenceReportArtifacts.id} and ${reportAccessCredentials.active} = true and ${reportAccessCredentials.deliveryStatus} is not null)`
      )
    )
    .orderBy(asc(reportGenerationJobs.updatedAt))
    .limit(limit);
}

/** Runs one check on its own: a failure is logged and recorded, and never stops the checks after it (a stuck refund must not hide a stuck payment, and the reverse). */
export async function isolated(summary: ReconciliationSummary, name: string, check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } catch (err) {
    summary.failures.push(name);
    logger.error("RECONCILIATION_CHECK_FAILED", { check: name, reason: err instanceof Error ? err.message : "Unknown error." });
  }
}

/** Runs one item of a check on its own, so one bad row (or one failed workflow start) does not stop the rest of the check. */
export async function perItem(summary: ReconciliationSummary, name: string, id: string, item: () => Promise<void>): Promise<void> {
  try {
    await item();
  } catch (err) {
    if (!summary.failures.includes(name)) summary.failures.push(name);
    logger.error("RECONCILIATION_ITEM_FAILED", { check: name, id, reason: err instanceof Error ? err.message : "Unknown error." });
  }
}

/** Everything the backstop reaches outside the database. Defaults are the real clients; a test injects its own so the real checks run in the real order. */
export interface ReconciliationDeps {
  db?: Db;
  stripeClient?: () => Pick<StripeClient, "retrieveCheckoutSession" | "retrieveRefund" | "createRefund" | "listRefundsForPayment">;
  resendClient?: () => ResendClient;
  startReportGeneration?: (jobId: string) => Promise<unknown>;
  startRefund?: (orderId: string, reason: RefundReason) => Promise<unknown>;
  startFollowUp?: (work: WebhookFollowUpWorkflow) => Promise<void>;
}

export async function runReconciliation(deps: ReconciliationDeps = {}): Promise<ReconciliationSummary> {
  const db = deps.db ?? getDb();
  const stripeClient = deps.stripeClient ?? createStripeClient;
  const resendClient = deps.resendClient ?? createResendClient;
  const startReportGeneration = deps.startReportGeneration ?? ((jobId: string) => start(reportGenerationWorkflow, [jobId]));
  const startRefund = deps.startRefund ?? ((orderId: string, reason: RefundReason) => start(processRefundWorkflow, [orderId, reason]));
  const summary: ReconciliationSummary = {
    restartedQueuedJobs: 0,
    refundsStartedForFailedGeneration: 0,
    resumedStaleRefunds: 0,
    redeliveredGuestReports: 0,
    reclaimedStaleInProgressJobs: 0,
    confirmedMissedPayments: 0,
    expiredAbandonedOrders: 0,
    settledRefunds: 0,
    completedJobsFromSavedReport: 0,
    deliveredNeverAttempted: 0,
    paymentExceptionRefundsSubmitted: 0,
    paymentExceptionsResolved: 0,
    paymentExceptionsOpen: 0,
    paymentExceptionsManual: 0,
    paymentExceptionsOverdue: 0,
    failures: [],
  };
  const noteFailure = (name: string) => {
    if (!summary.failures.includes(name)) summary.failures.push(name);
  };

  // Check 6: PENDING Orders Stripe may already have settled. Run first - a payment the webhook missed is the customer-visible emergency; the rest follow from it.
  await isolated(summary, "pending-orders", async () => {
    try {
      const pending = await reconcileStalePendingOrders(db, stripeClient(), deps.startFollowUp);
      summary.confirmedMissedPayments = pending.confirmed;
      summary.expiredAbandonedOrders = pending.expired;
      if (pending.failed > 0) noteFailure("pending-orders");
    } catch (err) {
      // A missing Stripe key or an outage must not stop the other checks.
      logger.error("PAYMENT_RECONCILIATION_STRIPE_UNAVAILABLE", { reason: err instanceof Error ? err.message : "Unknown error." });
      noteFailure("pending-orders");
    }
  });

  // Check 8: finish jobs whose report was already saved BEFORE checks 1 and 5 can restart them (a restart would generate a second report).
  await isolated(summary, "saved-report-unfinished-job", async () => {
    const result = await completeJobsWithSavedReport(db);
    summary.completedJobsFromSavedReport = result.completed;
    if (result.failed > 0) noteFailure("saved-report-unfinished-job");
  });

  // Check 1: ReportGenerationJob rows QUEUED past the grace period.
  await isolated(summary, "stuck-queued-jobs", async () => {
    for (const jobId of await listStuckQueuedJobIds(db)) {
      await perItem(summary, "stuck-queued-jobs", jobId, async () => {
        await startReportGeneration(jobId);
        summary.restartedQueuedJobs++;
      });
    }
  });

  // Check 5: ReportGenerationJob rows stranded IN_PROGRESS past a conservative threshold - see reclaimStaleInProgressJobs's own docstring.
  await isolated(summary, "stale-in-progress-jobs", async () => {
    summary.reclaimedStaleInProgressJobs = await reclaimStaleInProgressJobs(db, DEFAULT_STALE_IN_PROGRESS_RECLAIM_THRESHOLD_MS, startReportGeneration, () => noteFailure("stale-in-progress-jobs"));
  });

  // Check 2: Order rows PAID with an associated ReportGenerationJob.state = FAILED.
  await isolated(summary, "failed-generation-refunds", async () => {
    const paidFailedRows = await db
      .select({ orderId: orders.id })
      .from(orders)
      .innerJoin(reportGenerationJobs, eq(reportGenerationJobs.screeningRequestId, orders.screeningRequestId))
      .where(and(eq(orders.state, OrderState.PAID), eq(reportGenerationJobs.state, ReportGenerationJobState.FAILED)));
    for (const row of paidFailedRows) {
      await perItem(summary, "failed-generation-refunds", row.orderId, async () => {
        await startRefund(row.orderId, RefundReason.GENERATION_FAILURE);
        summary.refundsStartedForFailedGeneration++;
      });
    }
  });

  // Check 3: Order rows REFUND_PENDING past the grace period with no stripeRefundId recorded.
  await isolated(summary, "stale-refund-resubmission", async () => {
    for (const order of await listOrdersNeedingRefundResubmission(db)) {
      // The reason argument is only consulted by processRefund's PAID branch - resuming an already-REFUND_PENDING order never re-reads it.
      await perItem(summary, "stale-refund-resubmission", order.id, async () => {
        await startRefund(order.id, order.refundReason ?? RefundReason.CUSTOMER_REQUEST);
        summary.resumedStaleRefunds++;
      });
    }
  });

  // Check 7: a refund was submitted and its outcome never arrived - ask Stripe, and settle the order only from a refund that is this order's own.
  await isolated(summary, "refund-confirmation", async () => {
    const awaiting = await listRefundsAwaitingConfirmation(db, REFUND_CONFIRMATION_MIN_AGE_MS, RECONCILIATION_BATCH);
    if (awaiting.length === 0) return;
    const client = stripeClient();
    for (const order of awaiting) {
      await perItem(summary, "refund-confirmation", order.id, async () => {
        const settlement = await reconcileRefundWithStripe(db, client, order);
        if (settlement === "REFUNDED" || settlement === "REFUND_FAILED") {
          summary.settledRefunds++;
          logger.info("REFUND_RECONCILIATION_SETTLED", { orderId: order.id, settlement });
        } else if (settlement === "UNAVAILABLE") {
          noteFailure("refund-confirmation");
        }
      });
    }
  });

  // Check 4: ReportAccessCredential rows still EMAIL_PENDING/EMAIL_FAILED past the threshold.
  await isolated(summary, "guest-delivery", async () => {
    const staleDeliveries = await listStaleGuestDeliveries(db);
    if (staleDeliveries.length === 0) return;
    const resend = resendClient();
    for (const delivery of staleDeliveries) {
      await perItem(summary, "guest-delivery", delivery.reportArtifactId, async () => {
        // The order that authorized this report's job and is still paid - never another attempt for the same request.
        const [job] = await db.select({ authorization: reportGenerationJobs.generationAuthorization }).from(reportGenerationJobs).where(eq(reportGenerationJobs.evidenceReportArtifactId, delivery.reportArtifactId));
        const authorizingOrderId = (job?.authorization as { orderId?: string } | undefined)?.orderId;
        const [orderRow] = authorizingOrderId
          ? await db.select({ id: orders.id, customerEmail: orders.customerEmail }).from(orders).where(and(eq(orders.id, authorizingOrderId), eq(orders.state, OrderState.PAID)))
          : [];
        if (!orderRow) return; // no paying order to deliver to
        try {
          await deliverGuestReportAccess(db, resend, orderRow.customerEmail ?? undefined, delivery.reportArtifactId, orderRow.id);
          summary.redeliveredGuestReports++;
        } catch (err) {
          noteFailure("guest-delivery");
          logger.error("GUEST_DELIVERY_RECONCILIATION_FAILED", { reportArtifactId: delivery.reportArtifactId, reason: err instanceof Error ? err.message : "Unknown error." });
        }
      });
    }
  });

  // Check 9: a paid, complete report whose delivery was never even attempted.
  await isolated(summary, "never-delivered-reports", async () => {
    const never = await listPaidReportsNeverDelivered(db);
    if (never.length === 0) return;
    const resend = resendClient();
    for (const row of never) {
      await perItem(summary, "never-delivered-reports", row.reportArtifactId, async () => {
        await deliverGuestReportAccess(db, resend, row.customerEmail ?? undefined, row.reportArtifactId, row.orderId);
        summary.deliveredNeverAttempted++;
        logger.info("PAID_REPORT_DELIVERY_RECOVERED", { orderId: row.orderId, reportArtifactId: row.reportArtifactId });
      });
    }
  });

  // Check 10: payment exceptions - refund what is unambiguously the order's own payment, settle submitted refunds, tell the customer, and surface everything that waits for a person.
  await isolated(summary, "payment-exceptions", async () => {
    let resend: ResendClient | undefined;
    try {
      resend = resendClient();
    } catch {
      resend = undefined; // email being unconfigured must not stop the refunds themselves
    }
    const result = await processPaymentExceptions(db, stripeClient(), resend);
    summary.paymentExceptionRefundsSubmitted = result.refundsSubmitted;
    summary.paymentExceptionsResolved = result.resolved;
    if (result.failures > 0) noteFailure("payment-exceptions");
  });
  await isolated(summary, "payment-exceptions-visibility", async () => {
    const v = await paymentExceptionVisibility(db);
    summary.paymentExceptionsOpen = v.open + v.refundSubmitted;
    summary.paymentExceptionsManual = v.manual;
    summary.paymentExceptionsOverdue = v.overdue;
    if (v.manual > 0) logger.error("PAYMENT_EXCEPTION_NEEDS_ATTENTION", { manual: v.manual, open: v.open, refundSubmitted: v.refundSubmitted, oldestUnresolvedAgeMs: v.oldestUnresolvedAgeMs ?? undefined });
    if (v.overdue > 0) {
      logger.error("PAYMENT_EXCEPTION_ALERT", { overdue: v.overdue, oldestUnresolvedAgeMs: v.oldestUnresolvedAgeMs ?? undefined });
      noteFailure("payment-exceptions-overdue");
    }
  });

  logger.info("RECONCILIATION_COMPLETE", { ...summary, failures: summary.failures.join(",") });
  return summary;
}
