/**
 * Durable payment exception handling (founder-authorized 2026-12-11). Live Neon, stubbed Stripe and email. A captured payment whose amount or currency is wrong is never fulfilled; it is
 * recorded once, durably; an unambiguously-associated one is refunded in full exactly once and the customer told; anything ambiguous, and any refund that fails or stalls, goes to the manual
 * queue and is never refunded automatically; nothing is charged indefinitely unnoticed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import type Stripe from "stripe";
import { getDb, type Db } from "../../src/db/client.js";
import { orders, paymentExceptions, reportGenerationJobs, screeningRequests } from "../../src/db/schema.js";
import { createCheckoutSession, getOrderById, handleVerifiedWebhook, reconcileOrderWithStripe } from "../../src/order-payment/repository.js";
import { OrderState } from "../../src/order-payment/types.js";
import { MAX_REFUND_ATTEMPTS, paymentExceptionVisibility, processPaymentExceptions, resolvePaymentExceptionManually } from "../../src/order-payment/exceptions.js";
import { runReconciliation } from "../../src/checkout-fulfillment/reconciliation.js";
import { createFakeStripeClient } from "../fixtures/fake-stripe-client.js";
import { createFakeResendClient } from "../fixtures/fake-resend-client.js";
import { makeCheckoutSession, makeCheckoutSessionCompletedEvent } from "../fixtures/stripe.js";

const hasDb = Boolean(process.env["DATABASE_URL"]);
const RUN = crypto.randomUUID().slice(0, 8);
const URLS = { successUrl: "https://x/s", cancelUrl: "https://x/c" };

describe.skipIf(!hasDb)("payment exceptions - live Neon integration", () => {
  let db: Db;
  const requests: string[] = [];
  const exceptionIds = new Set<string>();
  beforeAll(() => {
    db = getDb();
  });
  afterAll(async () => {
    for (const id of requests) {
      await db.delete(paymentExceptions).where(eq(paymentExceptions.orderId, (await db.select({ id: orders.id }).from(orders).where(eq(orders.screeningRequestId, id)))[0]?.id ?? crypto.randomUUID()));
      await db.delete(orders).where(eq(orders.screeningRequestId, id));
      await db.delete(reportGenerationJobs).where(eq(reportGenerationJobs.screeningRequestId, id));
      await db.delete(screeningRequests).where(eq(screeningRequests.id, id));
    }
    if (exceptionIds.size) await db.delete(paymentExceptions).where(inArray(paymentExceptions.id, [...exceptionIds]));
  });

  async function makeOrder() {
    const [sr] = await db.insert(screeningRequests).values({ confirmedParcelId: `TEST-PIN-${RUN}-${Math.random()}`, projectType: "property-potential", projectDetails: {}, validationState: "VALID" }).returning();
    requests.push(sr!.id);
    const created = await createCheckoutSession(db, createFakeStripeClient(), { screeningRequestId: sr!.id, priceCents: 999, currency: "usd", ...URLS });
    if (created.outcome !== "CHECKOUT_URL") throw new Error("setup");
    return { orderId: created.orderId, sessionId: created.stripeCheckoutSessionId, screeningRequestId: sr!.id, pi: `pi_x_${RUN}_${created.orderId.slice(0, 8)}` };
  }
  const exceptionsFor = (orderId: string) => db.select().from(paymentExceptions).where(eq(paymentExceptions.orderId, orderId));
  const mismatchEvent = (o: Awaited<ReturnType<typeof makeOrder>>, over: { amountTotal?: number; currency?: string } = { amountTotal: 100 }) =>
    makeCheckoutSessionCompletedEvent({ orderId: o.orderId, sessionId: o.sessionId, paymentIntentId: o.pi, customerEmail: "buyer@example.com", ...over });
  async function mismatchedOrder(over?: { amountTotal?: number; currency?: string }) {
    const o = await makeOrder();
    await handleVerifiedWebhook(mismatchEvent(o, over));
    const [ex] = await exceptionsFor(o.orderId);
    exceptionIds.add(ex!.id);
    return { ...o, ex: ex! };
  }

  describe("recording", () => {
    it.each([
      ["a smaller amount", { amountTotal: 100 }, 100, "usd"],
      ["a larger amount", { amountTotal: 5000 }, 5000, "usd"],
      ["another currency", { currency: "eur" }, 999, "eur"],
    ])("a captured payment with %s is recorded durably, never fulfilled, and queued for refund", async (_n, over, paid, cur) => {
      const o = await makeOrder();
      const result = await handleVerifiedWebhook(mismatchEvent(o, over));
      expect(result.handled).toBe(false);
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.PENDING);
      expect(await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.screeningRequestId, o.screeningRequestId))).toHaveLength(0);
      const [ex] = await exceptionsFor(o.orderId);
      exceptionIds.add(ex!.id);
      expect(ex).toMatchObject({ kind: "CAPTURE_MISMATCH", state: "OPEN", autoRefundable: true, paidAmountCents: paid, paidCurrency: cur, expectedAmountCents: 999, expectedCurrency: "usd", stripePaymentIntentId: o.pi, customerEmail: "buyer@example.com" });
    });

    it("[idempotent + concurrent] the webhook, a redelivery and Stripe's own record seeing the same capture record ONE exception", async () => {
      const o = await makeOrder();
      const order = (await getOrderById(db, o.orderId))!;
      const stripe = { retrieveCheckoutSession: async () => makeCheckoutSession({ id: o.sessionId, status: "complete", payment_status: "paid", client_reference_id: o.orderId, payment_intent: o.pi, amount_total: 100, currency: "usd" }) };
      await Promise.all([handleVerifiedWebhook(mismatchEvent(o)), handleVerifiedWebhook(mismatchEvent(o)), reconcileOrderWithStripe(db, stripe, order), reconcileOrderWithStripe(db, stripe, order)]);
      const rows = await exceptionsFor(o.orderId);
      rows.forEach((r) => exceptionIds.add(r.id));
      expect(rows).toHaveLength(1);
    });

    it("a paid session that is NOT the order's own (a different stored session), or names no order, or an order that does not exist, is queued for a person and never auto-refundable", async () => {
      const o = await makeOrder();
      await handleVerifiedWebhook(makeCheckoutSessionCompletedEvent({ orderId: o.orderId, sessionId: "cs_someone_elses", paymentIntentId: `pi_foreign_${RUN}`, customerEmail: "x@example.com" }));
      const rows = await exceptionsFor(o.orderId);
      rows.forEach((r) => exceptionIds.add(r.id));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: "CAPTURE_UNASSOCIATED", state: "MANUAL", autoRefundable: false });
      const noOrder = makeCheckoutSessionCompletedEvent({ orderId: crypto.randomUUID(), sessionId: `cs_ghost_${RUN}`, paymentIntentId: `pi_ghost_${RUN}` });
      await handleVerifiedWebhook(noOrder);
      const ghost = await db.select().from(paymentExceptions).where(eq(paymentExceptions.stripePaymentIntentId, `pi_ghost_${RUN}`));
      ghost.forEach((r) => exceptionIds.add(r.id));
      expect(ghost[0]).toMatchObject({ kind: "CAPTURE_UNASSOCIATED", state: "MANUAL", autoRefundable: false });
    });

    it("an order that has not stored its session yet is queued, and resolved if the payment is later confirmed from Stripe's record", async () => {
      const o = await makeOrder();
      await db.update(orders).set({ stripeCheckoutSessionId: null }).where(eq(orders.id, o.orderId));
      await handleVerifiedWebhook(makeCheckoutSessionCompletedEvent({ orderId: o.orderId, sessionId: o.sessionId, paymentIntentId: o.pi }));
      const [queued] = await exceptionsFor(o.orderId);
      exceptionIds.add(queued!.id);
      expect(queued).toMatchObject({ kind: "CAPTURE_UNASSOCIATED", state: "MANUAL" });
      await db.update(orders).set({ stripeCheckoutSessionId: o.sessionId }).where(eq(orders.id, o.orderId)); // checkout resumption stores it
      await handleVerifiedWebhook(makeCheckoutSessionCompletedEvent({ orderId: o.orderId, sessionId: o.sessionId, paymentIntentId: o.pi }));
      expect((await getOrderById(db, o.orderId))?.state).toBe(OrderState.PAID);
      expect((await exceptionsFor(o.orderId))[0]).toMatchObject({ state: "RESOLVED" });
    });
  });

  describe("automatic full refund", () => {
    it("refunds exactly the captured amount once, with the stored key; settles from Stripe; closes the order; and a repeated or concurrent pass makes no second refund", async () => {
      const m = await mismatchedOrder({ amountTotal: 100 });
      const stripe = createFakeStripeClient();
      await Promise.all([processPaymentExceptions(db, stripe), processPaymentExceptions(db, stripe), processPaymentExceptions(db, stripe)]);
      const forThis = stripe.createdRefunds.filter((r) => r.intent?.exceptionId === m.ex.id);
      expect(new Set(forThis.map((r) => r.idempotencyKey))).toEqual(new Set([m.ex.refundIdempotencyKey])); // only ever the stored key
      expect(forThis.every((r) => r.intent?.amountCents === 100 && r.paymentIntentId === m.pi)).toBe(true);
      const refundId = `re_test_${m.ex.refundIdempotencyKey}`;
      expect((await exceptionsFor(m.orderId))[0]).toMatchObject({ state: "REFUND_SUBMITTED", stripeRefundId: refundId });
      stripe.refundsById.set(refundId, { ...stripe.refundsById.get(refundId)!, status: "succeeded" } as Stripe.Refund);
      await processPaymentExceptions(db, stripe);
      await processPaymentExceptions(db, stripe);
      expect((await exceptionsFor(m.orderId))[0]).toMatchObject({ state: "RESOLVED" });
      expect((await getOrderById(db, m.orderId))?.state).toBe(OrderState.EXPIRED); // the customer can start over
      expect(stripe.createdRefunds.filter((r) => r.intent?.exceptionId === m.ex.id).length).toBeLessThanOrEqual(3); // concurrent first pass at most replays the same key; never a different one
    });

    it("tells the customer once when the payment and customer are reliably identified; a failed send is retried, not lost", async () => {
      const m = await mismatchedOrder({ amountTotal: 100 });
      const stripe = createFakeStripeClient();
      const failing = createFakeResendClient({ failWithReason: "provider down" });
      // While the refund is merely requested nobody is told it succeeded (it could still fail).
      await processPaymentExceptions(db, stripe, createFakeResendClient());
      expect((await exceptionsFor(m.orderId))[0]!.customerNotifiedAt).toBeNull();
      const refundId = `re_test_${m.ex.refundIdempotencyKey}`;
      stripe.refundsById.set(refundId, { ...stripe.refundsById.get(refundId)!, status: "succeeded" } as Stripe.Refund);
      await processPaymentExceptions(db, stripe, failing);
      expect((await exceptionsFor(m.orderId))[0]!.customerNotifiedAt).toBeNull(); // the failed send is not marked as sent
      const ok = createFakeResendClient();
      await processPaymentExceptions(db, stripe, ok);
      const sentToThisCustomer = () => ok.sentEmails.filter((e) => e.text.includes(m.orderId)).length;
      expect((await exceptionsFor(m.orderId))[0]!.customerNotifiedAt).not.toBeNull();
      const countAfterFirst = sentToThisCustomer();
      await processPaymentExceptions(db, stripe, ok);
      expect(sentToThisCustomer()).toBe(countAfterFirst); // not sent again for this exception
    });

    it("an ambiguous payment is never refunded automatically: the order is no longer the pending one, or the payment already has another refund", async () => {
      const a = await mismatchedOrder({ amountTotal: 100 });
      await db.update(orders).set({ state: OrderState.EXPIRED }).where(eq(orders.id, a.orderId));
      const b = await mismatchedOrder({ amountTotal: 100 });
      const stripe = createFakeStripeClient();
      stripe.refundsById.set("re_other", { id: "re_other", object: "refund", status: "succeeded", payment_intent: b.pi, amount: 50, currency: "usd", metadata: {} } as unknown as Stripe.Refund);
      await processPaymentExceptions(db, stripe);
      expect((await exceptionsFor(a.orderId))[0]).toMatchObject({ state: "MANUAL" });
      expect((await exceptionsFor(b.orderId))[0]).toMatchObject({ state: "MANUAL" });
      expect(stripe.createdRefunds.filter((r) => r.paymentIntentId === a.pi || r.paymentIntentId === b.pi)).toHaveLength(0);
    });

    it("an unassociated payment is never refunded automatically, however many passes run", async () => {
      const o = await makeOrder();
      await handleVerifiedWebhook(makeCheckoutSessionCompletedEvent({ orderId: o.orderId, sessionId: "cs_not_this_orders", paymentIntentId: `pi_unrelated_${RUN}` }));
      (await exceptionsFor(o.orderId)).forEach((r) => exceptionIds.add(r.id));
      const stripe = createFakeStripeClient();
      for (let i = 0; i < 3; i++) await processPaymentExceptions(db, stripe);
      expect(stripe.createdRefunds.filter((r) => r.paymentIntentId === `pi_unrelated_${RUN}`)).toHaveLength(0);
    });

    it("a refund that fails or is canceled goes to the manual queue, with the order left PENDING (not closed)", async () => {
      const m = await mismatchedOrder({ amountTotal: 100 });
      const stripe = createFakeStripeClient();
      await processPaymentExceptions(db, stripe);
      const refundId = `re_test_${m.ex.refundIdempotencyKey}`;
      stripe.refundsById.set(refundId, { ...stripe.refundsById.get(refundId)!, status: "failed" } as Stripe.Refund);
      await processPaymentExceptions(db, stripe);
      expect((await exceptionsFor(m.orderId))[0]).toMatchObject({ state: "MANUAL" });
      expect((await getOrderById(db, m.orderId))?.state).toBe(OrderState.PENDING);
    });

    it("a refund submission that keeps failing is retried idempotently, then goes to a person after the limit; a permanent Stripe refusal goes at once", async () => {
      const m = await mismatchedOrder({ amountTotal: 100 });
      const stripe = createFakeStripeClient();
      stripe.createRefund = async () => {
        throw new Error("Stripe is down");
      };
      for (let i = 0; i < MAX_REFUND_ATTEMPTS; i++) await processPaymentExceptions(db, stripe);
      expect((await exceptionsFor(m.orderId))[0]).toMatchObject({ state: "MANUAL", attempts: MAX_REFUND_ATTEMPTS });
      const p = await mismatchedOrder({ amountTotal: 100 });
      const refusing = createFakeStripeClient();
      refusing.createRefund = async () => {
        throw Object.assign(new Error("charge already refunded"), { type: "StripeInvalidRequestError" });
      };
      await processPaymentExceptions(db, refusing);
      expect((await exceptionsFor(p.orderId))[0]).toMatchObject({ state: "MANUAL" });
    });

    it("a refund whose amount is not the full capture is refused and queued", async () => {
      const m = await mismatchedOrder({ amountTotal: 100 });
      const stripe = createFakeStripeClient();
      const original = stripe.createRefund.bind(stripe);
      stripe.createRefund = async (pi, key, intent) => ({ ...(await original(pi, key, intent)), amount: 40 }) as Stripe.Refund;
      await processPaymentExceptions(db, stripe);
      expect((await exceptionsFor(m.orderId))[0]).toMatchObject({ state: "MANUAL" });
    });
  });

  describe("review round 4 (decision 365ec566): defects in the exception processor itself", () => {
    it("a refund in a different currency, or one that is not this exception's, never resolves it", async () => {
      const m = await mismatchedOrder({ amountTotal: 100 });
      const stripe = createFakeStripeClient();
      await processPaymentExceptions(db, stripe);
      const refundId = `re_test_${m.ex.refundIdempotencyKey}`;
      stripe.refundsById.set(refundId, { ...stripe.refundsById.get(refundId)!, status: "succeeded", currency: "eur" } as Stripe.Refund);
      await processPaymentExceptions(db, stripe);
      expect((await exceptionsFor(m.orderId))[0]).toMatchObject({ state: "MANUAL" });
      expect((await getOrderById(db, m.orderId))?.state).toBe(OrderState.PENDING);
    });

    it("[crash recovery] an exception resolved but whose order was never closed is repaired on the next pass", async () => {
      const m = await mismatchedOrder({ amountTotal: 100 });
      const stripe = createFakeStripeClient();
      await processPaymentExceptions(db, stripe);
      const refundId = `re_test_${m.ex.refundIdempotencyKey}`;
      await db.update(paymentExceptions).set({ state: "RESOLVED", resolvedAt: new Date() }).where(eq(paymentExceptions.id, m.ex.id)); // crashed between resolving and closing
      expect((await getOrderById(db, m.orderId))?.state).toBe(OrderState.PENDING);
      expect(refundId).toBeTruthy();
      await processPaymentExceptions(db, stripe);
      expect((await getOrderById(db, m.orderId))?.state).toBe(OrderState.EXPIRED);
    });

    it("[lost response] a refund already tagged with this exception at Stripe is adopted by identity, never submitted again", async () => {
      const m = await mismatchedOrder({ amountTotal: 100 });
      const stripe = createFakeStripeClient();
      const existing = { id: `re_lost_${RUN}`, object: "refund", status: "pending", payment_intent: m.pi, amount: 100, currency: "usd", metadata: { exceptionId: m.ex.id } } as unknown as Stripe.Refund;
      stripe.refundsById.set(existing.id, existing);
      await processPaymentExceptions(db, stripe);
      expect(stripe.createdRefunds.filter((r) => r.paymentIntentId === m.pi)).toHaveLength(0);
      expect((await exceptionsFor(m.orderId))[0]).toMatchObject({ state: "REFUND_SUBMITTED", stripeRefundId: existing.id });
    });

    it("an incomplete refund history (a full page) never authorizes a submission", async () => {
      const m = await mismatchedOrder({ amountTotal: 100 });
      const stripe = createFakeStripeClient();
      stripe.listRefundsForPayment = async () => Array.from({ length: 20 }, (_, i) => ({ id: `re_old_${i}`, status: "failed", payment_intent: m.pi, amount: 100, currency: "usd", metadata: {} }) as unknown as Stripe.Refund);
      await processPaymentExceptions(db, stripe);
      expect((await exceptionsFor(m.orderId))[0]).toMatchObject({ state: "MANUAL" });
      expect(stripe.createdRefunds).toHaveLength(0);
    });

    it("a stalled pending refund goes to the back of the queue, so it cannot keep a later capture off the page", async () => {
      const stalled = await mismatchedOrder({ amountTotal: 100 });
      const stripe = createFakeStripeClient();
      await processPaymentExceptions(db, stripe, undefined, { limit: 1000 }); // submitted, pending forever
      const before = (await exceptionsFor(stalled.orderId))[0]!.updatedAt;
      await new Promise((r) => setTimeout(r, 20));
      await processPaymentExceptions(db, stripe, undefined, { limit: 1000 });
      expect((await exceptionsFor(stalled.orderId))[0]!.updatedAt.getTime()).toBeGreaterThan(before.getTime());
    });

    it("a refund's age is measured from when it was requested, not from the last time it was polled", async () => {
      const o = await makeOrder();
      await db.update(orders).set({ state: OrderState.REFUND_PENDING, stripePaymentIntentId: o.pi, stripeRefundId: `re_poll_${RUN}`, refundRequestedAt: new Date(Date.now() - 3 * 24 * 3600_000), updatedAt: new Date() }).where(eq(orders.id, o.orderId));
      await processPaymentExceptions(db, createFakeStripeClient());
      const rows = await exceptionsFor(o.orderId);
      rows.forEach((r) => exceptionIds.add(r.id));
      expect(rows[0]).toMatchObject({ kind: "REFUND_STUCK", state: "MANUAL" });
      await db.update(orders).set({ state: OrderState.REFUNDED }).where(eq(orders.id, o.orderId)); // it settled after all
      await processPaymentExceptions(db, createFakeStripeClient());
      expect((await exceptionsFor(o.orderId))[0]).toMatchObject({ state: "RESOLVED" });
    });

    it("an order for OTHER terms from before revision-bound checkout is retired and replaced, never relabeled with a revision for different terms", async () => {
      const [sr] = await db.insert(screeningRequests).values({ confirmedParcelId: `TEST-PIN-${RUN}-${Math.random()}`, projectType: "property-potential", projectDetails: {}, validationState: "VALID" }).returning();
      requests.push(sr!.id);
      const { lockPurchaseSnapshot } = await import("../../src/screening-request/snapshot.js");
      const { configurationRevision } = await import("../../src/screening-request/revision.js");
      await lockPurchaseSnapshot(db, sr!.id);
      const snapshot = (await db.select().from(screeningRequests).where(eq(screeningRequests.id, sr!.id)))[0]!.snapshot;
      const [legacy] = await db.insert(orders).values({ screeningRequestId: sr!.id, state: OrderState.PENDING, priceCents: 999, currency: "usd", checkoutCreationIdempotencyKey: crypto.randomUUID() }).returning();
      const newTerms = configurationRevision(snapshot, { priceCents: 1099, currency: "usd" });
      const result = await createCheckoutSession(db, createFakeStripeClient(), { screeningRequestId: sr!.id, priceCents: 1099, currency: "usd", ...URLS, configurationRevision: newTerms });
      expect(result.outcome).toBe("CHECKOUT_URL");
      const old = (await getOrderById(db, legacy!.id))!;
      expect(old.state).toBe(OrderState.EXPIRED);
      expect(old.configurationRevision).toBeUndefined();
      if (result.outcome === "CHECKOUT_URL") expect(await getOrderById(db, result.orderId)).toMatchObject({ priceCents: 1099, configurationRevision: newTerms });
    });

    it("Stripe reporting a session paid that does not match its order is queued for a person, not just logged", async () => {
      const o = await makeOrder();
      const order = (await getOrderById(db, o.orderId))!;
      const stripe = { retrieveCheckoutSession: async () => makeCheckoutSession({ id: o.sessionId, status: "complete", payment_status: "paid", client_reference_id: crypto.randomUUID(), payment_intent: `pi_anom_${RUN}`, amount_total: 999, currency: "usd" }) };
      expect((await reconcileOrderWithStripe(db, stripe, order)).outcome).toBe("UNKNOWN");
      const rows = await exceptionsFor(o.orderId);
      rows.forEach((r) => exceptionIds.add(r.id));
      expect(rows[0]).toMatchObject({ kind: "CAPTURE_UNASSOCIATED", state: "MANUAL" });
    });
  });

  describe("refund exceptions, visibility and the manual queue", () => {
    it("an order whose refund failed, or has stalled, becomes one manual exception each (idempotent), and never an automatic refund", async () => {
      const failed = await makeOrder();
      await db.update(orders).set({ state: OrderState.REFUND_FAILED, stripePaymentIntentId: failed.pi }).where(eq(orders.id, failed.orderId));
      const stuck = await makeOrder();
      await db.update(orders).set({ state: OrderState.REFUND_PENDING, stripePaymentIntentId: stuck.pi, refundRequestedAt: new Date(Date.now() - 3 * 24 * 3600_000), updatedAt: new Date(Date.now() - 3 * 24 * 3600_000) }).where(eq(orders.id, stuck.orderId));
      const stripe = createFakeStripeClient();
      await processPaymentExceptions(db, stripe);
      await processPaymentExceptions(db, stripe);
      const f = await exceptionsFor(failed.orderId);
      const s = await exceptionsFor(stuck.orderId);
      [...f, ...s].forEach((r) => exceptionIds.add(r.id));
      expect(f).toHaveLength(1);
      expect(f[0]).toMatchObject({ kind: "REFUND_FAILED", state: "MANUAL", autoRefundable: false });
      expect(s).toHaveLength(1);
      expect(s[0]).toMatchObject({ kind: "REFUND_STUCK", state: "MANUAL" });
      expect(stripe.createdRefunds).toHaveLength(0);
    });

    it("visibility counts unresolved exceptions and flags overdue ones; a person resolves a manual exception with a required note, once", async () => {
      const m = await mismatchedOrder({ amountTotal: 100 });
      await db.update(paymentExceptions).set({ detectedAt: new Date(Date.now() - 48 * 3600_000), state: "MANUAL" }).where(eq(paymentExceptions.id, m.ex.id));
      const v = await paymentExceptionVisibility(db);
      expect(v.manual).toBeGreaterThanOrEqual(1);
      expect(v.overdue).toBeGreaterThanOrEqual(1);
      expect(v.oldestUnresolvedAgeMs).toBeGreaterThan(24 * 3600_000);
      await expect(resolvePaymentExceptionManually(db, m.ex.id, "x")).rejects.toThrow(/note/);
      expect(await resolvePaymentExceptionManually(db, m.ex.id, "Refunded in the Stripe dashboard; customer emailed.")).toBe(true);
      expect(await resolvePaymentExceptionManually(db, m.ex.id, "again")).toBe(false);
      expect((await exceptionsFor(m.orderId))[0]).toMatchObject({ state: "RESOLVED", resolutionNote: "Refunded in the Stripe dashboard; customer emailed." });
    });

    it("the real cron runner processes exceptions and turns an overdue one into a visible failed run", async () => {
      const m = await mismatchedOrder({ amountTotal: 100 });
      await db.update(paymentExceptions).set({ detectedAt: new Date(Date.now() - 48 * 3600_000), state: "MANUAL", autoRefundable: false }).where(eq(paymentExceptions.id, m.ex.id));
      const stripe = createFakeStripeClient();
      const summary = await runReconciliation({ db, stripeClient: () => stripe, resendClient: () => createFakeResendClient(), startReportGeneration: async () => undefined, startRefund: async () => undefined });
      expect(summary.paymentExceptionsOverdue).toBeGreaterThanOrEqual(1);
      expect(summary.paymentExceptionsManual).toBeGreaterThanOrEqual(1);
      expect(summary.failures).toContain("payment-exceptions-overdue");
    });
  });
});
