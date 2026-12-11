/**
 * The approved fail-and-refund path, end to end for a PAID order (review rounds 2 and 3 found only unpaid prototype jobs were tested): a fence, deck and ADU whose zoning
 * cannot be read after payment end FAILED with no report, the cron backstop selects that paid order for a GENERATION_FAILURE refund, and the refund is requested for the
 * order's whole price. Live Neon and live public sources, with the zoning source made to fail; Stripe and the workflow runtime are stubbed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb, type Db } from "../../src/db/client.js";
import { evidenceReportArtifacts, orders, reportGenerationJobs, screeningRequests } from "../../src/db/schema.js";
import { claimQueuedJob } from "../../src/report-generation-job/repository.js";
import { runReportGenerationPipeline } from "../../src/report-generation-orchestrator/pipeline.js";
import { createCheckoutSession, getOrderById, handleVerifiedWebhook, processRefund } from "../../src/order-payment/repository.js";
import { OrderState, RefundReason } from "../../src/order-payment/types.js";
import { runReconciliation } from "../../src/checkout-fulfillment/reconciliation.js";
import { createFakeStripeClient } from "../fixtures/fake-stripe-client.js";
import { createFakeResendClient } from "../fixtures/fake-resend-client.js";
import { makeCheckoutSessionCompletedEvent } from "../fixtures/stripe.js";
import { snapshotDataSourceHealth, restoreDataSourceHealth, type DataSourceHealthSnapshot } from "../fixtures/data-source-health-fixture.js";

const hasDb = Boolean(process.env["DATABASE_URL"]);
const HEALTH = ["king-county-parcel-polygon", "seattle-building-outlines", "seattle-eca", "seattle-zoning", "seattle-landmarks", "seattle-frequent-transit"];
const NR = "1498301270";
const ROLES = { method: "USER_INDICATED", status: "ASSIGNED", frontEdgeRef: "edge-3", rearEdgeRef: "edge-1", sideEdgeRefs: ["edge-0", "edge-2"], multipleFrontageAnswer: "NO" };
const PLACED = { proposedPlacement: { anchor: { lat: 47.586094007341046, lng: -122.3116149461082 }, orientationDeg: 0 }, lotLineRoleAssignment: ROLES, primaryDwellingSelection: { status: "SELECTED", outlineId: "1270857812", method: "USER_CONFIRMED" } };
const PRODUCTS: Record<string, { projectType: string; details: Record<string, unknown> }> = {
  fence: { projectType: "fence", details: { heightFt: 6, locations: ["FRONT_SETBACK", "OTHER_SIDE_OR_REAR_SETBACK"], siteSlopes: false, wallRelation: "NONE", hasMasonryOrConcreteAbove6Ft: false } },
  deck: { projectType: "deck", details: { heightAboveGradeIn: 40, widthFt: 10, depthFt: 12, attachment: "DETACHED", buildingRelation: "OPEN_GROUND_BELOW", setbackLocations: ["SIDE_SETBACK"] } },
  adu: { projectType: "adu", details: { aduType: "DETACHED_NEW", widthFt: 16, depthFt: 20, stories: 1, bedrooms: 1, heightFt: 15, alleyAdjacent: false, existingPrincipalDwellingUnits: 1, existingAduCount: 0, ...PLACED } },
};

describe.skipIf(!hasDb)("a paid fence, deck or ADU whose zoning cannot be read fails and is refunded", () => {
  let db: Db;
  let health: DataSourceHealthSnapshot;
  const created: string[] = [];
  const realFetch = globalThis.fetch;
  beforeAll(async () => {
    db = getDb();
    health = await snapshotDataSourceHealth(db, HEALTH);
  });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    try {
      for (const id of created) {
        await db.delete(evidenceReportArtifacts).where(eq(evidenceReportArtifacts.screeningRequestId, id));
        await db.delete(orders).where(eq(orders.screeningRequestId, id));
        await db.delete(reportGenerationJobs).where(eq(reportGenerationJobs.screeningRequestId, id));
        await db.delete(screeningRequests).where(eq(screeningRequests.id, id));
      }
    } finally {
      await restoreDataSourceHealth(db, health);
    }
  });

  for (const product of Object.keys(PRODUCTS)) {
    it(`${product}: FAILED with no report -> the backstop selects the paid order -> a whole-price refund is requested exactly once`, async () => {
      const { projectType, details } = PRODUCTS[product]!;
      const snapshot = { workflowType: "EXISTING_PROPERTY", confirmedParcelId: NR, projectType, projectDetails: details };
      const [row] = await db.insert(screeningRequests).values({ workflowType: "EXISTING_PROPERTY", projectType, projectDetails: details, confirmedParcelId: NR, snapshot, snapshotTakenAt: new Date() } as never).returning({ id: screeningRequests.id });
      created.push(row!.id);
      // A real paid order and the job its confirmation creates.
      const checkout = await createCheckoutSession(db, createFakeStripeClient(), { screeningRequestId: row!.id, priceCents: 999, currency: "usd", successUrl: "https://x/s", cancelUrl: "https://x/c" });
      if (checkout.outcome !== "CHECKOUT_URL") throw new Error("setup");
      const pi = `pi_pf_${crypto.randomUUID().slice(0, 8)}`;
      await handleVerifiedWebhook(makeCheckoutSessionCompletedEvent({ orderId: checkout.orderId, sessionId: checkout.stripeCheckoutSessionId, paymentIntentId: pi }));
      const [job] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.screeningRequestId, row!.id));
      expect((job!.generationAuthorization as { type: string }).type).toBe("VERIFIED_PAYMENT");
      const claimed = await claimQueuedJob(db, job!.id);

      let zoningBlocked = 0;
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const url = String(input instanceof Request ? input.url : input);
        if (/Current_Land_Use_Zoning/.test(url)) {
          zoningBlocked++;
          return new Response("{}", { status: 503, statusText: "Service Unavailable" });
        }
        return realFetch(input, init);
      }) as typeof fetch;
      try {
        await runReportGenerationPipeline(db, claimed!);
      } finally {
        globalThis.fetch = realFetch;
      }
      expect(zoningBlocked).toBeGreaterThan(0);
      const [done] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.id, job!.id));
      expect(done!.state).toBe("FAILED");
      expect(done!.evidenceReportArtifactId).toBeNull();
      expect(await db.select().from(evidenceReportArtifacts).where(eq(evidenceReportArtifacts.screeningRequestId, row!.id))).toHaveLength(0);

      // The backstop (check 2) selects this paid order and starts the refund; run the refund it starts.
      const stripe = createFakeStripeClient();
      const refundStarts: [string, string][] = [];
      await runReconciliation({
        db,
        stripeClient: () => stripe,
        resendClient: () => createFakeResendClient(),
        startReportGeneration: async () => undefined,
        startRefund: async (orderId, reason) => {
          refundStarts.push([orderId, reason]);
          if (orderId === checkout.orderId) await processRefund(db, stripe, orderId, reason);
        },
      });
      expect(refundStarts).toContainEqual([checkout.orderId, RefundReason.GENERATION_FAILURE]);
      expect(stripe.createdRefunds.filter((r) => r.intent?.orderId === checkout.orderId)).toEqual([expect.objectContaining({ paymentIntentId: pi, intent: { amountCents: 999, orderId: checkout.orderId } })]);
      const order = (await getOrderById(db, checkout.orderId))!;
      expect(order.state).toBe(OrderState.REFUND_PENDING);
      expect(order.refundReason).toBe(RefundReason.GENERATION_FAILURE);
    }, 120_000);
  }
});
