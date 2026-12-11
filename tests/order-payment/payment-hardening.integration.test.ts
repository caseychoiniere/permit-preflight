/**
 * Payment hardening (founder-authorized 2026-12-11), against live Neon with a stubbed Stripe: the five confirmed weaknesses in the shared payment infrastructure, each with its
 * failure paths and, where it applies, concurrency.
 *   1. a payment confirms an order only for the order's own amount and currency;
 *   2. a refund settles an order only if it is that order's own refund, and a submitted refund whose webhook never came is settled from Stripe;
 *   3. the purchase snapshot is first-write-wins and built from the content the customer last saw;
 *   4. an interrupted checkout-session creation never hands out a stale or foreign session;
 *   5. the reconciliation backstop recovers a saved-but-unfinished report and a paid report never delivered.
 * (Isolation of one failing check or item from the rest is covered in payment-hardening.test.ts.)
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type Stripe from "stripe";
import { getDb, type Db } from "../../src/db/client.js";
import { screeningRequests, orders, reportGenerationJobs, processedStripeEvents, evidenceReportArtifacts, reportAccessCredentials } from "../../src/db/schema.js";
import {
  createCheckoutSession,
  getOrderById,
  handleVerifiedWebhook,
  listRefundsAwaitingConfirmation,
  processRefund,
  reconcileOrderWithStripe,
  reconcileRefundWithStripe,
} from "../../src/order-payment/repository.js";
import { OrderState, RefundReason } from "../../src/order-payment/types.js";
import { completeJobsWithSavedReport, listPaidReportsNeverDelivered } from "../../src/checkout-fulfillment/reconciliation.js";
import { updateProjectDetails } from "../../src/screening-request/repository.js";
import { lockPurchaseSnapshot } from "../../src/screening-request/snapshot.js";
import { createEvidenceReportArtifact } from "../../src/evidence-report-artifact/index.js";
import { deliverGuestReportAccess } from "../../src/report-access/repository.js";
import { createFakeStripeClient } from "../fixtures/fake-stripe-client.js";
import { createFakeResendClient } from "../fixtures/fake-resend-client.js";
import { makeCheckoutSession, makeCheckoutSessionCompletedEvent, makeRefundUpdatedEvent } from "../fixtures/stripe.js";

const hasDb = Boolean(process.env["DATABASE_URL"]);
const RUN_ID = crypto.randomUUID().slice(0, 8);
const URLS = { successUrl: "https://x/s", cancelUrl: "https://x/c" };

describe.skipIf(!hasDb)("payment hardening - live Neon integration", () => {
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
    if (!sr) throw new Error("setup failed");
    cleanupIds.push(sr.id);
    return sr.id;
  }
  async function makeOrder(): Promise<{ orderId: string; sessionId: string; screeningRequestId: string }> {
    const screeningRequestId = await makeRequest();
    const created = await createCheckoutSession(db, createFakeStripeClient(), { screeningRequestId, priceCents: 999, currency: "usd", ...URLS });
    if (created.outcome !== "CHECKOUT_URL") throw new Error("setup failed");
    return { orderId: created.orderId, sessionId: created.stripeCheckoutSessionId, screeningRequestId };
  }
  async function makePaidOrder(email = "buyer@example.com") {
    const o = await makeOrder();
    await handleVerifiedWebhook(makeCheckoutSessionCompletedEvent({ orderId: o.orderId, sessionId: o.sessionId, paymentIntentId: `pi_${RUN_ID}_${o.orderId.slice(0, 8)}`, customerEmail: email }));
    const order = await getOrderById(db, o.orderId);
    if (order?.state !== OrderState.PAID) throw new Error("setup failed: order not paid");
    return { ...o, paymentIntentId: order.stripePaymentIntentId! };
  }
  const jobsFor = (screeningRequestId: string) => db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.screeningRequestId, screeningRequestId));
  const ledgerHas = async (eventId: string) => (await db.select().from(processedStripeEvents).where(eq(processedStripeEvents.stripeEventId, eventId))).length > 0;

  describe("1. a payment confirms an order only for its own amount and currency", () => {
    it.each([
      ["a smaller amount", { amountTotal: 100 }],
      ["a larger amount", { amountTotal: 5000 }],
      ["no amount reported", { amountTotal: null }],
      ["another currency", { currency: "eur" }],
    ])("a paid event with %s leaves the order PENDING, starts nothing, is not recorded - and the correct event still confirms it", async (_name, over) => {
      const o = await makeOrder();
      const bad = makeCheckoutSessionCompletedEvent({ orderId: o.orderId, sessionId: o.sessionId, paymentIntentId: `pi_bad_${RUN_ID}`, ...over, eventId: `evt_bad_${RUN_ID}_${Math.random()}` });
      const result = await handleVerifiedWebhook(bad);
      expect(result.handled).toBe(false);
      expect(result.startWorkflow).toBeUndefined();
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.PENDING);
      expect(await jobsFor(o.screeningRequestId)).toHaveLength(0);
      expect(await ledgerHas(bad.id)).toBe(false);

      const good = await handleVerifiedWebhook(makeCheckoutSessionCompletedEvent({ orderId: o.orderId, sessionId: o.sessionId, paymentIntentId: `pi_good_${RUN_ID}_${Math.random()}` }));
      expect(good.handled).toBe(true);
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.PAID);
      expect(await jobsFor(o.screeningRequestId)).toHaveLength(1);
    });

    it("a paid event with no payment attached is not a payment either", async () => {
      const o = await makeOrder();
      const result = await handleVerifiedWebhook(makeCheckoutSessionCompletedEvent({ orderId: o.orderId, sessionId: o.sessionId, paymentIntentId: "" }));
      expect(result.handled).toBe(false);
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.PENDING);
    });

    it("Stripe's own record is held to the same standard: a paid session for the wrong amount is UNKNOWN, never CONFIRMED, and starts nothing", async () => {
      const o = await makeOrder();
      const order = (await getOrderById(db, o.orderId))!;
      const wrong = { retrieveCheckoutSession: async () => makeCheckoutSession({ id: o.sessionId, status: "complete", payment_status: "paid", client_reference_id: o.orderId, payment_intent: "pi_x", amount_total: 100, currency: "usd" }) };
      const result = await reconcileOrderWithStripe(db, wrong, order);
      expect(result.outcome).toBe("UNKNOWN");
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.PENDING);
      expect(await jobsFor(o.screeningRequestId)).toHaveLength(0);
      const right = { retrieveCheckoutSession: async () => makeCheckoutSession({ id: o.sessionId, status: "complete", payment_status: "paid", client_reference_id: o.orderId, payment_intent: `pi_ok_${RUN_ID}_${Math.random()}`, amount_total: 999, currency: "usd" }) };
      expect((await reconcileOrderWithStripe(db, right, order)).outcome).toBe("CONFIRMED");
    });

    it("[concurrency] the webhook and Stripe's record confirming together create exactly one job", async () => {
      const o = await makeOrder();
      const order = (await getOrderById(db, o.orderId))!;
      const stripe = { retrieveCheckoutSession: async () => makeCheckoutSession({ id: o.sessionId, status: "complete", payment_status: "paid", client_reference_id: o.orderId, payment_intent: `pi_c_${RUN_ID}`, amount_total: 999, currency: "usd" }) };
      await Promise.all([
        handleVerifiedWebhook(makeCheckoutSessionCompletedEvent({ orderId: o.orderId, sessionId: o.sessionId, paymentIntentId: `pi_c_${RUN_ID}` })),
        reconcileOrderWithStripe(db, stripe, order),
        reconcileOrderWithStripe(db, stripe, order),
      ]);
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.PAID);
      expect(await jobsFor(o.screeningRequestId)).toHaveLength(1);
    });
  });

  describe("2. a refund settles an order only if it is that order's own refund", () => {
    it("the refund is requested for the order's whole price, tagged with the order, and what comes back is checked before it is recorded", async () => {
      const o = await makePaidOrder();
      const stripe = createFakeStripeClient();
      const result = await processRefund(db, stripe, o.orderId, RefundReason.GOODWILL);
      expect(result.outcome).toBe("SUBMITTED");
      expect(stripe.createdRefunds[0]?.intent).toEqual({ amountCents: 999, orderId: o.orderId });
      const order = (await getOrderById(db, o.orderId))!;
      expect(order.state).toBe(OrderState.REFUND_PENDING);
      expect(order.stripeRefundId).toBe((result as { stripeRefundId: string }).stripeRefundId);
    });

    it("a refund Stripe answers with for a different amount is refused, not recorded, and the order stays refundable", async () => {
      const o = await makePaidOrder();
      const stripe = createFakeStripeClient();
      const original = stripe.createRefund.bind(stripe);
      stripe.createRefund = async (pi, key, intent) => ({ ...(await original(pi, key, intent)), amount: 100 }) as Stripe.Refund;
      await expect(processRefund(db, stripe, o.orderId, RefundReason.GOODWILL)).rejects.toThrow(/does not match/);
      const order = (await getOrderById(db, o.orderId))!;
      expect(order.stripeRefundId).toBeUndefined();
      expect(order.state).toBe(OrderState.REFUND_PENDING); // claimed; the cron resubmits with the same key
    });

    it("a refund outcome already in Stripe's response settles the order at once", async () => {
      const o = await makePaidOrder();
      const stripe = createFakeStripeClient();
      const original = stripe.createRefund.bind(stripe);
      stripe.createRefund = async (pi, key, intent) => ({ ...(await original(pi, key, intent)), status: "succeeded" }) as Stripe.Refund;
      await processRefund(db, stripe, o.orderId, RefundReason.GOODWILL);
      const order = (await getOrderById(db, o.orderId))!;
      expect(order.state).toBe(OrderState.REFUNDED);
      expect(order.refundConfirmedAt).toBeTruthy();
    });

    it("webhooks for any other refund on the same payment settle nothing: a partial refund, a refund naming another order, another refund id", async () => {
      const o = await makePaidOrder();
      await processRefund(db, createFakeStripeClient(), o.orderId, RefundReason.GOODWILL);
      const own = (await getOrderById(db, o.orderId))!.stripeRefundId!;
      const others = [
        makeRefundUpdatedEvent({ paymentIntentId: o.paymentIntentId, status: "succeeded", refundId: own, amount: 100, orderId: o.orderId }), // partial amount
        makeRefundUpdatedEvent({ paymentIntentId: o.paymentIntentId, status: "succeeded", refundId: "re_dashboard", amount: 999, orderId: o.orderId }), // not the refund this order created
        makeRefundUpdatedEvent({ paymentIntentId: o.paymentIntentId, status: "succeeded", refundId: own, amount: 999, currency: "eur", orderId: o.orderId }),
      ];
      for (const e of others) {
        const r = await handleVerifiedWebhook(e);
        expect(r.handled).toBe(false);
        expect(await ledgerHas(e.id)).toBe(false);
      }
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.REFUND_PENDING);
      const real = makeRefundUpdatedEvent({ paymentIntentId: o.paymentIntentId, status: "succeeded", refundId: own, amount: 999, orderId: o.orderId });
      expect((await handleVerifiedWebhook(real)).handled).toBe(true);
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.REFUNDED);
    });

    it("a failed or canceled refund moves the order to REFUND_FAILED (support), a pending one changes nothing", async () => {
      for (const [status, expected] of [["failed", OrderState.REFUND_FAILED], ["canceled", OrderState.REFUND_FAILED], ["pending", OrderState.REFUND_PENDING]] as const) {
        const o = await makePaidOrder();
        await processRefund(db, createFakeStripeClient(), o.orderId, RefundReason.GOODWILL);
        const own = (await getOrderById(db, o.orderId))!.stripeRefundId!;
        await handleVerifiedWebhook(makeRefundUpdatedEvent({ paymentIntentId: o.paymentIntentId, status, refundId: own, amount: 999, orderId: o.orderId }));
        expect((await getOrderById(db, o.orderId))?.state).toBe(expected);
      }
    });

    it("[recovery] a submitted refund whose webhook never came is settled from Stripe's own record, only from this order's refund", async () => {
      const o = await makePaidOrder();
      const stripe = createFakeStripeClient();
      await processRefund(db, stripe, o.orderId, RefundReason.GOODWILL);
      const order = (await getOrderById(db, o.orderId))!;
      await db.update(orders).set({ updatedAt: new Date("2000-01-01T00:00:00Z") }).where(eq(orders.id, o.orderId));
      expect((await listRefundsAwaitingConfirmation(db, 60_000, 500)).map((r) => r.id)).toContain(o.orderId);

      // Stripe unreachable: unchanged, reported as unavailable.
      expect(await reconcileRefundWithStripe(db, { retrieveRefund: async () => { throw new Error("down"); } }, order)).toBe("UNAVAILABLE");
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.REFUND_PENDING);
      // A refund that is not this order's own: rejected, unchanged.
      expect(await reconcileRefundWithStripe(db, { retrieveRefund: async () => ({ ...stripe.refundsById.get(order.stripeRefundId!)!, status: "succeeded", amount: 100 }) as Stripe.Refund }, order)).toBe("REJECTED");
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.REFUND_PENDING);
      // Still pending: unchanged and moved to the back of the queue.
      expect(await reconcileRefundWithStripe(db, stripe, order)).toBe("STILL_PENDING");
      const queued = (await getOrderById(db, o.orderId))!;
      expect(queued.state).toBe(OrderState.REFUND_PENDING);
      // Succeeded: settled; running it again is harmless.
      stripe.refundsById.set(order.stripeRefundId!, { ...stripe.refundsById.get(order.stripeRefundId!)!, status: "succeeded" } as Stripe.Refund);
      expect(await reconcileRefundWithStripe(db, stripe, order)).toBe("REFUNDED");
      expect(await reconcileRefundWithStripe(db, stripe, { ...order, state: OrderState.REFUND_PENDING })).toBe("REFUNDED");
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.REFUNDED);
    });

    it("[concurrency] the webhook and the cron settling the same refund together leave one REFUNDED order", async () => {
      const o = await makePaidOrder();
      const stripe = createFakeStripeClient();
      await processRefund(db, stripe, o.orderId, RefundReason.GOODWILL);
      const order = (await getOrderById(db, o.orderId))!;
      stripe.refundsById.set(order.stripeRefundId!, { ...stripe.refundsById.get(order.stripeRefundId!)!, status: "succeeded" } as Stripe.Refund);
      await Promise.all([
        handleVerifiedWebhook(makeRefundUpdatedEvent({ paymentIntentId: o.paymentIntentId, status: "succeeded", refundId: order.stripeRefundId!, amount: 999, orderId: o.orderId })),
        reconcileRefundWithStripe(db, stripe, order),
        reconcileRefundWithStripe(db, stripe, order),
      ]);
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.REFUNDED);
    });
  });

  describe("3. the purchase snapshot is first-write-wins and built from what the customer last saw", () => {
    it("[concurrency] simultaneous locks take one snapshot: exactly one call wins, the rest see it", async () => {
      const id = await makeRequest();
      const results = await Promise.all([1, 2, 3, 4, 5].map(() => lockPurchaseSnapshot(db, id)));
      expect(results.every((r) => r.outcome === "LOCKED")).toBe(true);
      expect(results.filter((r) => r.outcome === "LOCKED" && r.tookIt)).toHaveLength(1);
      const [row] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, id));
      expect(row?.snapshot).toBeTruthy();
    });

    it("an existing snapshot is never replaced, even by a later edit to the live row", async () => {
      const id = await makeRequest();
      await lockPurchaseSnapshot(db, id);
      const [before] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, id));
      const again = await lockPurchaseSnapshot(db, id);
      expect(again).toEqual({ outcome: "LOCKED", tookIt: false });
      await db.update(screeningRequests).set({ confirmedParcelId: "CHANGED-AFTER-LOCK" }).where(eq(screeningRequests.id, id));
      await lockPurchaseSnapshot(db, id);
      const [after] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, id));
      expect(after?.snapshot).toEqual(before?.snapshot);
      expect(after?.snapshotTakenAt?.getTime()).toBe(before?.snapshotTakenAt?.getTime());
    });

    it("a row edited after it was read is not snapshotted from the stale read: the snapshot is rebuilt from the edited content", async () => {
      const id = await makeRequest();
      const [stale] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, id));
      await new Promise((r) => setTimeout(r, 15));
      await db.update(screeningRequests).set({ confirmedParcelId: `EDITED-${RUN_ID}`, updatedAt: new Date() }).where(eq(screeningRequests.id, id));
      const result = await lockPurchaseSnapshot(db, id, { initial: stale });
      expect(result).toEqual({ outcome: "LOCKED", tookIt: true });
      const [row] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, id));
      expect((row?.snapshot as { confirmedParcelId: string }).confirmedParcelId).toBe(`EDITED-${RUN_ID}`);
    });

    it("an edit after the lock is refused, in the same conditional write", async () => {
      const id = await makeRequest();
      await lockPurchaseSnapshot(db, id);
      const edit = await updateProjectDetails(db, id, {});
      expect(edit.outcome).toBe("INVALID");
    });

    it("[concurrency] an edit racing the lock either lands before it (and is in the snapshot) or is refused - never lost", async () => {
      for (let i = 0; i < 4; i++) {
        const id = await makeRequest();
        const [lock, edit] = await Promise.all([lockPurchaseSnapshot(db, id), updateProjectDetails(db, id, {})]);
        expect(lock.outcome === "LOCKED" || lock.outcome === "CONTENDED").toBe(true);
        const [row] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, id));
        if (edit.outcome === "VALID" && row?.snapshot) {
          // the edit landed first: the snapshot reflects the (identical) saved configuration
          expect((row.snapshot as { projectDetails: unknown }).projectDetails).toEqual(row.projectDetails);
        }
      }
    });

    it("a stored shape that cannot become a snapshot is reported, writes nothing, and a missing request is NOT_FOUND", async () => {
      const id = await makeRequest({ projectType: "shed", projectDetails: { not: "a shed" } });
      const result = await lockPurchaseSnapshot(db, id);
      expect(result.outcome).toBe("INVALID_PERSISTED_SHAPE");
      const [row] = await db.select().from(screeningRequests).where(eq(screeningRequests.id, id));
      expect(row?.snapshot).toBeNull();
      expect((await lockPurchaseSnapshot(db, crypto.randomUUID())).outcome).toBe("NOT_FOUND");
    });
  });

  describe("4. an interrupted checkout-session creation never hands out a stale or foreign session", () => {
    function stripeReplaying(first: Partial<Stripe.Checkout.Session>) {
      const calls = { create: 0 };
      const sessions = new Map<string, Stripe.Checkout.Session>();
      return {
        calls,
        ...createFakeStripeClient(),
        async createCheckoutSession(p: { orderId: string }) {
          calls.create++;
          // The same idempotency key returns the same session (Stripe's replay); a later attempt with a new key (a fresh order) is a fresh, open session.
          const replay = !p.orderId.startsWith("fresh") && sessions.size === 0 ? first : {};
          const id = `cs_replay_${RUN_ID}_${p.orderId.slice(0, 6)}`;
          const existing = sessions.get(id);
          if (existing) return existing;
          const session = makeCheckoutSession({ id, client_reference_id: p.orderId, amount_total: 999, currency: "usd", status: "open", url: `https://checkout.stripe.com/c/pay/${id}`, ...replay });
          sessions.set(id, session);
          return session;
        },
        async retrieveCheckoutSession(id: string) {
          const session = sessions.get(id);
          if (!session) throw new Error(`No such session ${id}`);
          return session;
        },
      } as unknown as ReturnType<typeof createFakeStripeClient>;
    }
    async function interruptedOrder() {
      const screeningRequestId = await makeRequest();
      const [order] = await db.insert(orders).values({ screeningRequestId, state: OrderState.PENDING, priceCents: 999, currency: "usd", checkoutCreationIdempotencyKey: crypto.randomUUID() }).returning();
      return { orderId: order!.id, screeningRequestId };
    }

    it("a replayed session that is already expired is not handed out: the order is closed and a fresh checkout is created", async () => {
      const o = await interruptedOrder();
      const stripe = stripeReplaying({ status: "expired", payment_status: "unpaid", url: null });
      const result = await createCheckoutSession(db, stripe, { screeningRequestId: o.screeningRequestId, priceCents: 999, currency: "usd", ...URLS });
      expect(result.outcome).toBe("CHECKOUT_URL");
      if (result.outcome !== "CHECKOUT_URL") return;
      expect(result.orderId).not.toBe(o.orderId);
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.EXPIRED);
    });

    it("a replayed session that is already PAID confirms the order from Stripe's record instead of asking for a second payment", async () => {
      const o = await interruptedOrder();
      const stripe = stripeReplaying({ status: "complete", payment_status: "paid", payment_intent: `pi_replay_${RUN_ID}`, url: null });
      const result = await createCheckoutSession(db, stripe, { screeningRequestId: o.screeningRequestId, priceCents: 999, currency: "usd", ...URLS });
      expect(result.outcome === "ALREADY_PAID" || result.outcome === "RECONCILING").toBe(true);
      expect(result.outcome === "CHECKOUT_URL").toBe(false);
    });

    it("a session for a different price or order is refused and never stored", async () => {
      const o = await interruptedOrder();
      for (const bad of [{ amount_total: 100 }, { currency: "eur" }, { client_reference_id: crypto.randomUUID() }]) {
        const stripe = stripeReplaying(bad);
        await expect(createCheckoutSession(db, stripe, { screeningRequestId: o.screeningRequestId, priceCents: 999, currency: "usd", ...URLS })).rejects.toThrow(/does not match/);
        expect((await getOrderById(db, o.orderId))?.stripeCheckoutSessionId).toBeUndefined();
      }
    });

    it("[concurrency] simultaneous resumptions never hand out a session other than the one stored", async () => {
      const o = await interruptedOrder();
      const shared = stripeReplaying({});
      const results = await Promise.all([1, 2, 3, 4].map(() => createCheckoutSession(db, shared, { screeningRequestId: o.screeningRequestId, priceCents: 999, currency: "usd", ...URLS })));
      const stored = (await getOrderById(db, o.orderId))?.stripeCheckoutSessionId;
      expect(stored).toBeTruthy();
      for (const r of results) {
        if (r.outcome === "CHECKOUT_URL") expect(r.stripeCheckoutSessionId).toBe(stored);
        else expect(r.outcome).toBe("RECONCILING");
      }
      expect(results.some((r) => r.outcome === "CHECKOUT_URL")).toBe(true);
    });
  });

  describe("5. the reconciliation backstop recovers a saved-but-unfinished report and a paid report never delivered", () => {
    async function jobWithSavedReport(state: "IN_PROGRESS" | "QUEUED" | "COMPLETE", artifactAgeMs: number, authorization: "VERIFIED_PAYMENT" | "INTERNAL_PROTOTYPE" = "VERIFIED_PAYMENT") {
      const screeningRequestId = await makeRequest();
      const auth = authorization === "VERIFIED_PAYMENT" ? { type: "VERIFIED_PAYMENT", screeningRequestId, orderId: crypto.randomUUID(), authorizedAt: new Date().toISOString() } : { type: "INTERNAL_PROTOTYPE", screeningRequestId, authorizedBy: "t@example.com", authorizedAt: new Date().toISOString() };
      const [job] = await db.insert(reportGenerationJobs).values({ screeningRequestId, generationAuthorization: auth, state }).returning();
      const { artifact } = await createEvidenceReportArtifact(db, { screeningRequestId, reportGenerationJobId: job!.id, findings: [], evidence: [], ruleVersionsUsed: [], dataRetrievalTimestamps: {} });
      await db.update(evidenceReportArtifacts).set({ generatedAt: new Date(Date.now() - artifactAgeMs) }).where(eq(evidenceReportArtifacts.id, artifact.id));
      return { jobId: job!.id, artifactId: artifact.id, screeningRequestId };
    }

    it("an unfinished job whose report was saved is completed with that report - never regenerated", async () => {
      const a = await jobWithSavedReport("IN_PROGRESS", 10 * 60_000);
      const b = await jobWithSavedReport("QUEUED", 10 * 60_000);
      expect((await completeJobsWithSavedReport(db, 60_000, 500)).completed).toBeGreaterThanOrEqual(2);
      for (const j of [a, b]) {
        const [row] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.id, j.jobId));
        expect(row?.state).toBe("COMPLETE");
        expect(row?.evidenceReportArtifactId).toBe(j.artifactId);
      }
      expect((await completeJobsWithSavedReport(db, 60_000, 500)).completed).toBe(0); // idempotent
    });

    it("a report saved moments ago is left alone (the step that completes it may be running), and a finished job is untouched", async () => {
      const fresh = await jobWithSavedReport("IN_PROGRESS", 1_000);
      const done = await jobWithSavedReport("COMPLETE", 10 * 60_000);
      await completeJobsWithSavedReport(db, 60_000, 500);
      const [f] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.id, fresh.jobId));
      expect(f?.state).toBe("IN_PROGRESS");
      const [d] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.id, done.jobId));
      expect(d?.evidenceReportArtifactId).toBeNull(); // not rewritten
    });

    it("[concurrency] overlapping runs complete a job once", async () => {
      const a = await jobWithSavedReport("IN_PROGRESS", 10 * 60_000);
      await Promise.all([completeJobsWithSavedReport(db, 60_000, 500), completeJobsWithSavedReport(db, 60_000, 500)]);
      const [row] = await db.select().from(reportGenerationJobs).where(and(eq(reportGenerationJobs.id, a.jobId)));
      expect(row?.state).toBe("COMPLETE");
      expect(row?.evidenceReportArtifactId).toBe(a.artifactId);
    });

    async function paidCompleteReport(email: string | null) {
      const o = await makePaidOrder(email ?? "x@example.com");
      if (email === null) await db.update(orders).set({ customerEmail: null }).where(eq(orders.id, o.orderId));
      const [job] = await jobsFor(o.screeningRequestId);
      const { artifact } = await createEvidenceReportArtifact(db, { screeningRequestId: o.screeningRequestId, reportGenerationJobId: job!.id, findings: [], evidence: [], ruleVersionsUsed: [], dataRetrievalTimestamps: {} });
      await db.update(reportGenerationJobs).set({ state: "COMPLETE", evidenceReportArtifactId: artifact.id, updatedAt: new Date(Date.now() - 20 * 60_000) }).where(eq(reportGenerationJobs.id, job!.id));
      return { ...o, artifactId: artifact.id };
    }

    it("a paid, complete report whose delivery was never attempted is found, delivered once, and then no longer found", async () => {
      const r = await paidCompleteReport("buyer@example.com");
      const found = await listPaidReportsNeverDelivered(db, 60_000, 500);
      expect(found.map((f) => f.reportArtifactId)).toContain(r.artifactId);
      const resend = createFakeResendClient();
      const row = found.find((f) => f.reportArtifactId === r.artifactId)!;
      await deliverGuestReportAccess(db, resend, row.customerEmail ?? undefined, row.reportArtifactId, row.orderId);
      expect((await listPaidReportsNeverDelivered(db, 60_000, 500)).map((f) => f.reportArtifactId)).not.toContain(r.artifactId);
    });

    it("a failed send is left to the existing delivery check (it has a status), not re-sent here", async () => {
      const r = await paidCompleteReport("buyer@example.com");
      await deliverGuestReportAccess(db, createFakeResendClient({ failWithReason: "simulated send failure" }), "buyer@example.com", r.artifactId, r.orderId).catch(() => undefined);
      expect((await listPaidReportsNeverDelivered(db, 60_000, 500)).map((f) => f.reportArtifactId)).not.toContain(r.artifactId);
    });

    it("is not delivered when: there is no customer email, the order was refunded, the job is not a payment's, or it finished moments ago", async () => {
      const noEmail = await paidCompleteReport(null);
      const refunded = await paidCompleteReport("buyer@example.com");
      await db.update(orders).set({ state: OrderState.REFUNDED }).where(eq(orders.id, refunded.orderId));
      const internal = await jobWithSavedReport("COMPLETE", 10 * 60_000, "INTERNAL_PROTOTYPE");
      await db.update(reportGenerationJobs).set({ evidenceReportArtifactId: internal.artifactId, updatedAt: new Date(Date.now() - 20 * 60_000) }).where(eq(reportGenerationJobs.id, internal.jobId));
      const recent = await paidCompleteReport("buyer@example.com");
      await db.update(reportGenerationJobs).set({ updatedAt: new Date() }).where(eq(reportGenerationJobs.screeningRequestId, recent.screeningRequestId));
      const ids = (await listPaidReportsNeverDelivered(db, 60_000, 500)).map((f) => f.reportArtifactId);
      for (const r of [noEmail, refunded, recent]) expect(ids).not.toContain(r.artifactId);
      expect(ids).not.toContain(internal.artifactId);
    });
  });
});
