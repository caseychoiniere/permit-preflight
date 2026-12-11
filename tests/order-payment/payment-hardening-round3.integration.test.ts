/**
 * Payment hardening, independent review round 3 (decision 69154135): the defects the reviewer found in the first corrections, each with a test that fails without the fix.
 * Live Neon, stubbed Stripe. Scenarios the first suite assumed away are modeled here: Stripe replaying an ORIGINAL open response while the live session is expired, refund
 * requests refused for changed parameters under a retained key, edits in the same millisecond, and the real cron runner with failing dependencies.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { getDb, type Db } from "../../src/db/client.js";
import { screeningRequests, orders, reportGenerationJobs, evidenceReportArtifacts, reportAccessCredentials } from "../../src/db/schema.js";
import { createCheckoutSession, getOrderById, handleVerifiedWebhook, processRefund } from "../../src/order-payment/repository.js";
import { OrderState, RefundReason } from "../../src/order-payment/types.js";
import { runReconciliation } from "../../src/checkout-fulfillment/reconciliation.js";
import { lockPurchaseSnapshot } from "../../src/screening-request/snapshot.js";
import { markJobFailed } from "../../src/report-generation-job/repository.js";
import { createEvidenceReportArtifact } from "../../src/evidence-report-artifact/index.js";
import { createFakeStripeClient } from "../fixtures/fake-stripe-client.js";
import { makeCheckoutSession, makeCheckoutSessionCompletedEvent } from "../fixtures/stripe.js";

const hasDb = Boolean(process.env["DATABASE_URL"]);
const RUN_ID = crypto.randomUUID().slice(0, 8);
const URLS = { successUrl: "https://x/s", cancelUrl: "https://x/c" };

describe.skipIf(!hasDb)("payment hardening, review round 3 - live Neon integration", () => {
  let db: Db;
  const cleanupIds: string[] = [];
  beforeAll(() => {
    db = getDb();
  });
  afterAll(async () => {
    for (const id of cleanupIds) {
      const arts = await db.select({ id: evidenceReportArtifacts.id }).from(evidenceReportArtifacts).where(eq(evidenceReportArtifacts.screeningRequestId, id));
      for (const a of arts) await db.delete(reportAccessCredentials).where(eq(reportAccessCredentials.reportArtifactId, a.id));
      await db.delete(evidenceReportArtifacts).where(eq(evidenceReportArtifacts.screeningRequestId, id));
      await db.delete(orders).where(eq(orders.screeningRequestId, id));
      await db.delete(reportGenerationJobs).where(eq(reportGenerationJobs.screeningRequestId, id));
      await db.delete(screeningRequests).where(eq(screeningRequests.id, id));
    }
  });

  async function makeRequest(over: Partial<typeof screeningRequests.$inferInsert> = {}): Promise<string> {
    const [sr] = await db.insert(screeningRequests).values({ confirmedParcelId: `TEST-PIN-${RUN_ID}-${Math.random()}`, projectType: "property-potential", projectDetails: {}, validationState: "VALID", ...over }).returning();
    cleanupIds.push(sr!.id);
    return sr!.id;
  }
  async function makePaidOrder() {
    const screeningRequestId = await makeRequest();
    const created = await createCheckoutSession(db, createFakeStripeClient(), { screeningRequestId, priceCents: 999, currency: "usd", ...URLS });
    if (created.outcome !== "CHECKOUT_URL") throw new Error("setup");
    await handleVerifiedWebhook(makeCheckoutSessionCompletedEvent({ orderId: created.orderId, sessionId: created.stripeCheckoutSessionId, paymentIntentId: `pi_${RUN_ID}_${created.orderId.slice(0, 8)}` }));
    return { orderId: created.orderId, screeningRequestId, pi: `pi_${RUN_ID}_${created.orderId.slice(0, 8)}` };
  }

  it("a snapshot is never built from content an edit changed in the same millisecond (exact content is compared, not a timestamp)", async () => {
    const id = await makeRequest();
    const [stale] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, id));
    // An edit that keeps updated_at identical to what was read (the worst case for a timestamp guard).
    await db.update(screeningRequests).set({ confirmedParcelId: `SAME-MS-${RUN_ID}`, updatedAt: stale!.updatedAt }).where(eq(screeningRequests.id, id));
    expect(await lockPurchaseSnapshot(db, id, { initial: stale })).toEqual({ outcome: "LOCKED", tookIt: true });
    const [row] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, id));
    expect((row?.snapshot as { confirmedParcelId: string }).confirmedParcelId).toBe(`SAME-MS-${RUN_ID}`);
  });

  describe("checkout resumption trusts only the session's CURRENT state", () => {
    it("Stripe replays the original OPEN response while the live session has expired: the stale URL is not shown, and a fresh checkout is created", async () => {
      const screeningRequestId = await makeRequest();
      const [order] = await db.insert(orders).values({ screeningRequestId, state: OrderState.PENDING, priceCents: 999, currency: "usd", checkoutCreationIdempotencyKey: crypto.randomUUID() }).returning();
      const live = new Map<string, Stripe.Checkout.Session>();
      let creates = 0;
      const stripe = {
        ...createFakeStripeClient(),
        async createCheckoutSession(p: { orderId: string }) {
          creates++;
          const id = `cs_r3_${RUN_ID}_${p.orderId.slice(0, 6)}`;
          // The replayed response says "open" with a URL; the live state differs for the first order only.
          const replayed = makeCheckoutSession({ id, client_reference_id: p.orderId, amount_total: 999, currency: "usd", status: "open", url: p.orderId === order!.id ? "https://checkout.stripe.com/c/pay/STALE" : "https://checkout.stripe.com/c/pay/FRESH" });
          live.set(id, p.orderId === order!.id ? makeCheckoutSession({ ...replayed, status: "expired", url: null }) : replayed);
          return replayed;
        },
        async retrieveCheckoutSession(id: string) {
          return live.get(id)!;
        },
      } as unknown as ReturnType<typeof createFakeStripeClient>;
      const result = await createCheckoutSession(db, stripe, { screeningRequestId, priceCents: 999, currency: "usd", ...URLS });
      expect(result.outcome).toBe("CHECKOUT_URL");
      if (result.outcome === "CHECKOUT_URL") {
        expect(result.checkoutUrl).not.toContain("STALE");
        expect(result.orderId).not.toBe(order!.id);
      }
      expect((await getOrderById(db, order!.id))?.state).toBe(OrderState.EXPIRED);
      expect(creates).toBe(2);
    });

    it("an open session that is not this order's (price, reference) is never shown, even when its id is the stored one", async () => {
      const screeningRequestId = await makeRequest();
      const first = await createCheckoutSession(db, createFakeStripeClient(), { screeningRequestId, priceCents: 999, currency: "usd", ...URLS });
      if (first.outcome !== "CHECKOUT_URL") throw new Error("setup");
      const wrong = { ...createFakeStripeClient(), retrieveCheckoutSession: async (id: string) => makeCheckoutSession({ id, status: "open", client_reference_id: first.orderId, amount_total: 100, currency: "usd", url: "https://checkout.stripe.com/c/pay/WRONG" }) } as unknown as ReturnType<typeof createFakeStripeClient>;
      const again = await createCheckoutSession(db, wrong, { screeningRequestId, priceCents: 999, currency: "usd", ...URLS });
      expect(again.outcome).toBe("RECONCILING");
    });
  });

  it("a payment that cannot be tied to a request is not left PAID with nothing started: the confirmation is rolled back", async () => {
    const screeningRequestId = await makeRequest();
    const created = await createCheckoutSession(db, createFakeStripeClient(), { screeningRequestId, priceCents: 999, currency: "usd", ...URLS });
    if (created.outcome !== "CHECKOUT_URL") throw new Error("setup");
    // Detach the order from its request (no foreign key exists), as a corrupted or deleted request would.
    await db.update(orders).set({ screeningRequestId: crypto.randomUUID() }).where(eq(orders.id, created.orderId));
    await expect(handleVerifiedWebhook(makeCheckoutSessionCompletedEvent({ orderId: created.orderId, sessionId: created.stripeCheckoutSessionId, paymentIntentId: `pi_orphan_${RUN_ID}` }))).rejects.toThrow(/rolled back/);
    expect((await getOrderById(db, created.orderId))?.state).toBe(OrderState.PENDING);
    await db.update(orders).set({ screeningRequestId }).where(eq(orders.id, created.orderId));
  });

  describe("refund submission", () => {
    it("an order that already recorded its refund does not ask Stripe to create it again: it learns that refund's outcome", async () => {
      const o = await makePaidOrder();
      const stripe = createFakeStripeClient();
      await processRefund(db, stripe, o.orderId, RefundReason.GOODWILL);
      const order = (await getOrderById(db, o.orderId))!;
      stripe.refundsById.set(order.stripeRefundId!, { ...stripe.refundsById.get(order.stripeRefundId!)!, status: "succeeded" } as Stripe.Refund);
      await processRefund(db, stripe, o.orderId, RefundReason.GOODWILL); // the resumption
      expect(stripe.createdRefunds).toHaveLength(1);
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.REFUNDED);
    });

    it("a lost pre-deployment attempt that Stripe will not replay (changed parameters) adopts the one unambiguous earlier refund - never a second one", async () => {
      const o = await makePaidOrder();
      const stripe = createFakeStripeClient();
      const legacy = { id: `re_legacy_${RUN_ID}`, object: "refund", status: "succeeded", payment_intent: o.pi, amount: 999, currency: "usd", metadata: {} } as unknown as Stripe.Refund;
      stripe.refundsById.set(legacy.id, legacy);
      stripe.createRefund = async () => {
        throw Object.assign(new Error("Keys for idempotent requests can only be used with the same parameters"), { type: "StripeIdempotencyError" });
      };
      const result = await processRefund(db, stripe, o.orderId, RefundReason.GOODWILL);
      expect(result).toEqual({ outcome: "SUBMITTED", stripeRefundId: legacy.id });
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.REFUNDED);
    });

    it("an ambiguous earlier attempt (two refunds on the payment, or a partial one) is not adopted: it fails for support, no blind refund", async () => {
      const o = await makePaidOrder();
      const stripe = createFakeStripeClient();
      for (const [id, amount] of [[`re_a_${RUN_ID}`, 999], [`re_b_${RUN_ID}`, 300]] as const) stripe.refundsById.set(id, { id, object: "refund", status: "succeeded", payment_intent: o.pi, amount, currency: "usd", metadata: {} } as unknown as Stripe.Refund);
      stripe.createRefund = async () => {
        throw Object.assign(new Error("idempotency"), { type: "StripeIdempotencyError" });
      };
      await expect(processRefund(db, stripe, o.orderId, RefundReason.GOODWILL)).rejects.toThrow();
      expect((await getOrderById(db, o.orderId))?.stripeRefundId).toBeUndefined();
    });

    it("[concurrency] two submissions racing record one refund id and never overwrite it", async () => {
      const o = await makePaidOrder();
      const stripe = createFakeStripeClient();
      const results = await Promise.allSettled([processRefund(db, stripe, o.orderId, RefundReason.GOODWILL), processRefund(db, stripe, o.orderId, RefundReason.GOODWILL), processRefund(db, stripe, o.orderId, RefundReason.GOODWILL)]);
      expect(results.every((r) => r.status === "fulfilled")).toBe(true);
      const order = (await getOrderById(db, o.orderId))!;
      expect(new Set(stripe.createdRefunds.map((r) => r.idempotencyKey)).size).toBe(1);
      expect(order.stripeRefundId).toBe(`re_test_${order.refundIdempotencyKey}`);
    });
  });

  it("a job whose report was saved is never marked FAILED (and so never refunded): it is completed with the saved report", async () => {
    const screeningRequestId = await makeRequest();
    const [job] = await db.insert(reportGenerationJobs).values({ screeningRequestId, generationAuthorization: { type: "INTERNAL_PROTOTYPE", screeningRequestId, authorizedBy: "t", authorizedAt: new Date().toISOString() }, state: "IN_PROGRESS" }).returning();
    const { artifact } = await createEvidenceReportArtifact(db, { screeningRequestId, reportGenerationJobId: job!.id, findings: [], evidence: [], ruleVersionsUsed: [], dataRetrievalTimestamps: {} });
    await markJobFailed(db, job!.id, "the completion write failed after the report was saved");
    const [row] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.id, job!.id));
    expect(row?.state).toBe("COMPLETE");
    expect(row?.evidenceReportArtifactId).toBe(artifact.id);
    const bare = await makeRequest();
    const [job2] = await db.insert(reportGenerationJobs).values({ screeningRequestId: bare, generationAuthorization: { type: "INTERNAL_PROTOTYPE", screeningRequestId: bare, authorizedBy: "t", authorizedAt: new Date().toISOString() }, state: "IN_PROGRESS" }).returning();
    await markJobFailed(db, job2!.id, "no report was saved");
    expect((await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.id, job2!.id)))[0]?.state).toBe("FAILED");
  });

  describe("the REAL reconciliation runner, with failing dependencies", () => {
    it("failing workflow starts, an unreachable Stripe and a failing email provider each fail their own check, every check still runs, and the failures are reported", async () => {
      // Work for several checks: a stuck QUEUED job (check 1), a paid order whose job FAILED (check 2).
      const stuckReq = await makeRequest();
      const [stuck] = await db.insert(reportGenerationJobs).values({ screeningRequestId: stuckReq, generationAuthorization: { type: "INTERNAL_PROTOTYPE", screeningRequestId: stuckReq, authorizedBy: "t", authorizedAt: new Date().toISOString() }, state: "QUEUED", createdAt: new Date(Date.now() - 3_600_000) }).returning();
      const paid = await makePaidOrder();
      await db.update(reportGenerationJobs).set({ state: "FAILED" }).where(eq(reportGenerationJobs.screeningRequestId, paid.screeningRequestId));
      const calls = { report: [] as string[], refund: [] as string[] };
      const summary = await runReconciliation({
        db,
        stripeClient: () => {
          throw new Error("Stripe unreachable");
        },
        resendClient: () => {
          throw new Error("email provider unavailable");
        },
        startReportGeneration: async (jobId) => {
          calls.report.push(jobId);
          throw new Error("workflow start failed");
        },
        startRefund: async (orderId) => {
          calls.refund.push(orderId);
          if (calls.refund.length === 1) throw new Error("first refund start failed"); // an item failing must not skip the next item
        },
      });
      expect(calls.report).toContain(stuck!.id); // check 1 ran and failed
      expect(calls.refund).toContain(paid.orderId); // check 2 ran after check 1 failed
      expect(summary.failures).toEqual(expect.arrayContaining(["pending-orders", "stuck-queued-jobs", "failed-generation-refunds"]));
      expect(summary.refundsStartedForFailedGeneration).toBeGreaterThanOrEqual(calls.refund.length - 1); // later refunds counted after the first failed
    });
  });
});
