/**
 * A fake StripeClient matching order-payment/stripe-client.ts's StripeClient shape exactly -
 * used by the order-payment integration suite so DB-focused Unit 2B correctness (the corrected
 * refund state machine, checkout resumability, webhook idempotency) can be verified against a
 * real Neon database without a real Stripe API call or STRIPE_SECRET_KEY. Never used to test
 * Stripe integration itself - that is tests/order-payment/stripe-live.integration.test.ts's job
 * (real `stripe` SDK, STRIPE_SECRET_KEY-gated).
 */

import type Stripe from "stripe";
import type { CreateCheckoutSessionParams, RefundIntent, StripeClient } from "../../src/order-payment/stripe-client.js";
import { makeCheckoutSession } from "./stripe.js";

export interface FakeStripeClientOptions {
  /** Simulates a live Stripe Checkout Session status different from what a test might otherwise
   * assume - used to exercise Pattern 1's live-Stripe-state-check branch. */
  sessionStatusOverride?: Record<string, { status: Stripe.Checkout.Session.Status; payment_status?: Stripe.Checkout.Session.PaymentStatus }>;
}

export function createFakeStripeClient(options: FakeStripeClientOptions = {}): StripeClient & { createdSessions: CreateCheckoutSessionParams[]; createdRefunds: { paymentIntentId: string; idempotencyKey: string; intent?: RefundIntent }[]; refundsById: Map<string, Stripe.Refund> } {
  const createdSessions: CreateCheckoutSessionParams[] = [];
  const createdRefunds: { paymentIntentId: string; idempotencyKey: string; intent?: RefundIntent }[] = [];
  const refundsById = new Map<string, Stripe.Refund>();
  const sessionsByOrderId = new Map<string, Stripe.Checkout.Session>();
  const sessionsById = new Map<string, Stripe.Checkout.Session>();
  const expiredSessionIds = new Set<string>();

  return {
    createdSessions,
    createdRefunds,
    refundsById,
    async createCheckoutSession(params: CreateCheckoutSessionParams): Promise<Stripe.Checkout.Session> {
      createdSessions.push(params);
      const session = makeCheckoutSession({ id: `cs_test_${params.orderId}_${createdSessions.length}`, client_reference_id: params.orderId, amount_total: params.priceCents, currency: params.currency });
      sessionsByOrderId.set(params.orderId, session);
      sessionsById.set(session.id, makeCheckoutSession({ id: session.id, client_reference_id: params.orderId, amount_total: params.priceCents, currency: params.currency, url: session.url }));
      return session;
    },
    async expireCheckoutSession(stripeCheckoutSessionId: string): Promise<Stripe.Checkout.Session> {
      expiredSessionIds.add(stripeCheckoutSessionId);
      return makeCheckoutSession({ id: stripeCheckoutSessionId, status: "expired" });
    },
    async retrieveCheckoutSession(stripeCheckoutSessionId: string): Promise<Stripe.Checkout.Session> {
      const override = options.sessionStatusOverride?.[stripeCheckoutSessionId];
      const known = sessionsById.get(stripeCheckoutSessionId);
      if (expiredSessionIds.has(stripeCheckoutSessionId)) return makeCheckoutSession({ id: stripeCheckoutSessionId, status: "expired", payment_status: "unpaid", ...(known ? { client_reference_id: known.client_reference_id, amount_total: known.amount_total, currency: known.currency } : {}) });
      return makeCheckoutSession({
        id: stripeCheckoutSessionId,
        ...(known ? { client_reference_id: known.client_reference_id, amount_total: known.amount_total, currency: known.currency, url: known.url } : {}),
        status: override?.status ?? "open",
        payment_status: override?.payment_status ?? "unpaid",
      });
    },
    constructWebhookEvent(): Stripe.Event {
      throw new Error("Fake StripeClient never verifies webhook signatures - tests construct Stripe.Event fixtures directly (see tests/fixtures/stripe.ts).");
    },
    async createRefund(stripePaymentIntentId: string, refundIdempotencyKey: string, intent?: RefundIntent): Promise<Stripe.Refund> {
      createdRefunds.push({ paymentIntentId: stripePaymentIntentId, idempotencyKey: refundIdempotencyKey, ...(intent ? { intent } : {}) });
      // Stripe's idempotency: the same key returns the same refund. A new refund starts "pending" (a refund is confirmed by Stripe afterwards, never in the same response).
      const id = `re_test_${refundIdempotencyKey}`;
      const refund =
        refundsById.get(id) ??
        ({ id, object: "refund", status: "pending", payment_intent: stripePaymentIntentId, amount: intent?.amountCents ?? 999, currency: "usd", metadata: intent ? { ...(intent.orderId ? { orderId: intent.orderId } : {}), ...(intent.exceptionId ? { exceptionId: intent.exceptionId } : {}) } : {} } as unknown as Stripe.Refund);
      refundsById.set(id, refund);
      return refund;
    },
    async listRefundsForPayment(stripePaymentIntentId: string): Promise<Stripe.Refund[]> {
      return [...refundsById.values()].filter((r) => r.payment_intent === stripePaymentIntentId);
    },
    async retrieveRefund(stripeRefundId: string): Promise<Stripe.Refund> {
      const refund = refundsById.get(stripeRefundId);
      if (!refund) throw new Error(`No such refund: ${stripeRefundId}`);
      return refund;
    },
  };
}
