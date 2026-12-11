/**
 * Revision-bound checkout (founder-authorized 2026-12-11): a customer buys exactly the configuration (and terms) they reviewed. Live Neon, stubbed Stripe. Stale tabs, concurrent edits,
 * duplicate requests, interrupted creation, changed terms, and the generation-time agreement of order, snapshot and terms.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb, type Db } from "../../src/db/client.js";
import { orders, reportGenerationJobs, screeningRequests } from "../../src/db/schema.js";
import { createCheckoutSession, getOrderById, handleVerifiedWebhook } from "../../src/order-payment/repository.js";
import { OrderState } from "../../src/order-payment/types.js";
import { initiateCheckout } from "../../src/checkout-fulfillment/index.js";
import { getReportPrice } from "../../src/checkout-fulfillment/types.js";
import { updateProjectDetails } from "../../src/screening-request/repository.js";
import { lockPurchaseSnapshot } from "../../src/screening-request/snapshot.js";
import { configurationRevision, currentRevision } from "../../src/screening-request/revision.js";
import { claimQueuedJob } from "../../src/report-generation-job/repository.js";
import { runReportGenerationPipeline } from "../../src/report-generation-orchestrator/pipeline.js";
import { POST as checkoutRoute } from "../../app/api/checkout/route.js";
import { createFakeStripeClient } from "../fixtures/fake-stripe-client.js";
import { makeCheckoutSessionCompletedEvent } from "../fixtures/stripe.js";

const hasDb = Boolean(process.env["DATABASE_URL"]);
const RUN = crypto.randomUUID().slice(0, 8);
const URLS = { successUrl: "https://x/s", cancelUrl: "https://x/c" };
const terms = () => getReportPrice();
const FENCE_A = { heightFt: 6, locations: ["FRONT_SETBACK"], siteSlopes: false, wallRelation: "NONE", hasMasonryOrConcreteAbove6Ft: false };
const FENCE_B = { ...FENCE_A, heightFt: 4 };

describe.skipIf(!hasDb)("revision-bound checkout - live Neon integration", () => {
  let db: Db;
  const created: string[] = [];
  beforeAll(() => {
    db = getDb();
  });
  afterAll(async () => {
    for (const id of created) {
      await db.delete(orders).where(eq(orders.screeningRequestId, id));
      await db.delete(reportGenerationJobs).where(eq(reportGenerationJobs.screeningRequestId, id));
      await db.delete(screeningRequests).where(eq(screeningRequests.id, id));
    }
  });

  /** A fence request the customer has configured and "reviewed": the revision the server returned for it. */
  async function reviewedFence(details: Record<string, unknown> = FENCE_A) {
    const [row] = await db.insert(screeningRequests).values({ confirmedParcelId: `TEST-PIN-${RUN}-${Math.random()}`, projectType: "fence", projectDetails: {}, validationState: "DRAFT" }).returning();
    created.push(row!.id);
    const saved = await updateProjectDetails(db, row!.id, details);
    if (saved.outcome !== "VALID") throw new Error(`setup: ${JSON.stringify(saved)}`);
    return { id: row!.id, revision: currentRevision(saved.row, terms())! };
  }
  const reload = async (id: string) => (await db.select().from(screeningRequests).where(eq(screeningRequests.id, id)))[0]!;

  it("a revision is returned for a configured request, and changes when the configuration or the terms change", async () => {
    const a = await reviewedFence();
    expect(a.revision).toMatch(/^[0-9a-f]{32}$/);
    const edited = await updateProjectDetails(db, a.id, FENCE_B);
    expect(edited.outcome).toBe("VALID");
    const b = currentRevision(await reload(a.id), terms())!;
    expect(b).not.toBe(a.revision);
    expect(currentRevision(await reload(a.id), { priceCents: terms().priceCents + 100, currency: terms().currency })).not.toBe(b);
  });

  describe("stale tabs", () => {
    it("a tab that reviewed an older configuration is refused before anything is locked, checked or charged, and told the current revision", async () => {
      const a = await reviewedFence(FENCE_A);
      await updateProjectDetails(db, a.id, FENCE_B); // another tab edited it
      const current = currentRevision(await reload(a.id), terms())!;
      const result = await initiateCheckout(db, createFakeStripeClient(), { screeningRequestId: a.id, reviewedRevision: a.revision, ...URLS });
      expect(result).toEqual({ outcome: "STALE_REVISION", currentRevision: current });
      expect((await reload(a.id)).snapshot).toBeNull();
      expect(await db.select().from(orders).where(eq(orders.screeningRequestId, a.id))).toHaveLength(0);
    });

    it("after the purchase lock, an old revision is still refused, and the locked snapshot is the one that was reviewed", async () => {
      const a = await reviewedFence(FENCE_A);
      expect(await lockPurchaseSnapshot(db, a.id, { reviewed: { revision: a.revision, terms: terms() } })).toEqual({ outcome: "LOCKED", tookIt: true });
      expect(configurationRevision((await reload(a.id)).snapshot, terms())).toBe(a.revision);
      const stale = await lockPurchaseSnapshot(db, a.id, { reviewed: { revision: "0".repeat(32), terms: terms() } });
      expect(stale.outcome).toBe("STALE_REVISION");
      expect((await updateProjectDetails(db, a.id, FENCE_B)).outcome).toBe("INVALID"); // and no edit can land after the lock
    });

    it("a changed price makes every older tab stale", async () => {
      const a = await reviewedFence();
      const original = process.env["REPORT_PRICE_CENTS"];
      process.env["REPORT_PRICE_CENTS"] = String(terms().priceCents + 100);
      try {
        const result = await initiateCheckout(db, createFakeStripeClient(), { screeningRequestId: a.id, reviewedRevision: a.revision, ...URLS });
        expect(result.outcome).toBe("STALE_REVISION");
      } finally {
        if (original === undefined) delete process.env["REPORT_PRICE_CENTS"];
        else process.env["REPORT_PRICE_CENTS"] = original;
      }
    });

    it("the checkout route refuses a request that names no reviewed revision (400), and a stale one with a 409 that says to review the current configuration", async () => {
      const a = await reviewedFence();
      const missing = await checkoutRoute(new Request("http://localhost/api/checkout", { method: "POST", body: JSON.stringify({ screeningRequestId: a.id }) }));
      expect(missing.status).toBe(400);
      expect(((await missing.json()) as { code: string }).code).toBe("REVISION_REQUIRED");
      await updateProjectDetails(db, a.id, FENCE_B);
      const previous = process.env["STRIPE_SECRET_KEY"];
      process.env["STRIPE_SECRET_KEY"] = previous ?? "sk_test_dummy_for_route_construction_only";
      try {
        const stale = await checkoutRoute(new Request("http://localhost/api/checkout", { method: "POST", body: JSON.stringify({ screeningRequestId: a.id, reviewedRevision: a.revision }) }));
        expect(stale.status).toBe(409);
        expect(await stale.json()).toMatchObject({ code: "STALE_REVISION", currentRevision: expect.stringMatching(/^[0-9a-f]{32}$/) });
      } finally {
        if (previous === undefined) delete process.env["STRIPE_SECRET_KEY"];
      }
    });
  });

  describe("concurrent revisions", () => {
    it("[concurrency] an edit racing the checkout lock: the snapshot is the reviewed revision or nothing is locked - never a different configuration", async () => {
      for (let i = 0; i < 4; i++) {
        const a = await reviewedFence(FENCE_A);
        const [lock, edit] = await Promise.all([lockPurchaseSnapshot(db, a.id, { reviewed: { revision: a.revision, terms: terms() } }), updateProjectDetails(db, a.id, FENCE_B)]);
        const row = await reload(a.id);
        if (row.snapshot) expect(configurationRevision(row.snapshot, terms())).toBe(a.revision);
        if (lock.outcome === "LOCKED") expect(edit.outcome).toBe("INVALID");
        else expect(["STALE_REVISION", "CONTENDED"]).toContain(lock.outcome);
      }
    });
  });

  describe("the order, session and retries carry the revision", () => {
    it("an order is created for the reviewed revision and its Stripe session records it; a duplicate request is the same order", async () => {
      const a = await reviewedFence();
      await lockPurchaseSnapshot(db, a.id, { reviewed: { revision: a.revision, terms: terms() } });
      const stripe = createFakeStripeClient();
      const args = { screeningRequestId: a.id, priceCents: terms().priceCents, currency: terms().currency, ...URLS, configurationRevision: a.revision };
      const [first, second] = await Promise.all([createCheckoutSession(db, stripe, args), createCheckoutSession(db, stripe, args)]);
      const all = await db.select().from(orders).where(eq(orders.screeningRequestId, a.id));
      expect(all).toHaveLength(1);
      expect(all[0]!.configurationRevision).toBe(a.revision);
      expect(stripe.createdSessions.every((s) => s.configurationRevision === a.revision)).toBe(true);
      for (const r of [first, second]) if (r.outcome === "CHECKOUT_URL") expect(r.orderId).toBe(all[0]!.id);
    });

    it("an interrupted creation resumes for the same revision; for NEW terms the old order is retired (its session expired first) and a fresh one is created", async () => {
      const a = await reviewedFence();
      await lockPurchaseSnapshot(db, a.id, { reviewed: { revision: a.revision, terms: terms() } });
      const [interrupted] = await db.insert(orders).values({ screeningRequestId: a.id, state: OrderState.PENDING, priceCents: 999, currency: "usd", configurationRevision: a.revision, checkoutCreationIdempotencyKey: crypto.randomUUID() }).returning();
      const stripe = createFakeStripeClient();
      const resumed = await createCheckoutSession(db, stripe, { screeningRequestId: a.id, priceCents: 999, currency: "usd", ...URLS, configurationRevision: a.revision });
      expect(resumed.outcome).toBe("CHECKOUT_URL");
      if (resumed.outcome === "CHECKOUT_URL") expect(resumed.orderId).toBe(interrupted!.id);

      const newTermsRevision = configurationRevision((await reload(a.id)).snapshot, { priceCents: 1099, currency: "usd" });
      const fresh = await createCheckoutSession(db, stripe, { screeningRequestId: a.id, priceCents: 1099, currency: "usd", ...URLS, configurationRevision: newTermsRevision });
      expect(fresh.outcome).toBe("CHECKOUT_URL");
      expect((await getOrderById(db, interrupted!.id))?.state).toBe(OrderState.EXPIRED);
      if (fresh.outcome === "CHECKOUT_URL") {
        const order = (await getOrderById(db, fresh.orderId))!;
        expect(order).toMatchObject({ priceCents: 1099, configurationRevision: newTermsRevision, state: OrderState.PENDING });
      }
    });

    it("an order from before revision-bound checkout (no revision) takes the reviewed one once", async () => {
      const a = await reviewedFence();
      await lockPurchaseSnapshot(db, a.id, { reviewed: { revision: a.revision, terms: terms() } });
      const [legacy] = await db.insert(orders).values({ screeningRequestId: a.id, state: OrderState.PENDING, priceCents: 999, currency: "usd", checkoutCreationIdempotencyKey: crypto.randomUUID() }).returning();
      await createCheckoutSession(db, createFakeStripeClient(), { screeningRequestId: a.id, priceCents: 999, currency: "usd", ...URLS, configurationRevision: a.revision });
      expect((await getOrderById(db, legacy!.id))?.configurationRevision).toBe(a.revision);
    });
  });

  describe("generation agrees with the purchase", () => {
    async function paidJob(tamper: boolean) {
      const a = await reviewedFence();
      await lockPurchaseSnapshot(db, a.id, { reviewed: { revision: a.revision, terms: terms() } });
      const checkout = await createCheckoutSession(db, createFakeStripeClient(), { screeningRequestId: a.id, priceCents: terms().priceCents, currency: terms().currency, ...URLS, configurationRevision: a.revision });
      if (checkout.outcome !== "CHECKOUT_URL") throw new Error("setup");
      if (tamper) await db.update(orders).set({ configurationRevision: "f".repeat(32) }).where(eq(orders.id, checkout.orderId));
      await handleVerifiedWebhook(makeCheckoutSessionCompletedEvent({ orderId: checkout.orderId, sessionId: checkout.stripeCheckoutSessionId, paymentIntentId: `pi_rev_${RUN}_${Math.random()}` }));
      const [job] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.screeningRequestId, a.id));
      return { job: (await claimQueuedJob(db, job!.id))!, id: a.id };
    }
    it("a purchase whose order revision does not match the stored snapshot fails (and so is refunded) before any report is generated", async () => {
      const { job } = await paidJob(true);
      await runReportGenerationPipeline(db, job);
      const [done] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.id, job.id));
      expect(done!.state).toBe("FAILED");
      expect(JSON.stringify(done!.failureReasons)).toMatch(/does not match the stored purchase snapshot/);
      expect(done!.evidenceReportArtifactId).toBeNull();
    });
  });
});
