/**
 * Concrete Stripe adapter - a narrow wrapper around the official `stripe` SDK, mirroring
 * `rule-research-assistant/anthropic-client.ts`'s shape (env-only credential, structurally
 * distinct instance, throws at construction time if the key is missing - never falls back to a
 * fabricated response).
 *
 * Test/live-mode separation (NFR-U2B-4, infrastructure-design.md): STRIPE_SECRET_KEY is either a
 * test-mode or live-mode key depending on environment - this module has no opinion on which; the
 * environment it runs in decides. Never mixed with a webhook secret of the other mode (enforced
 * by deployment configuration, not by this code).
 */

import Stripe from "stripe";

export interface StripeClientOptions {
  /** Defaults to process.env.STRIPE_SECRET_KEY. Only pass explicitly from a test harness. */
  apiKey?: string;
}

export interface CreateCheckoutSessionParams {
  /** BR-U2B-14: the already-durable internal Order ID, passed as Stripe's client_reference_id so
   * a later webhook can be reconciled even if this application never persisted the resulting
   * session ID. */
  orderId: string;
  priceCents: number;
  currency: string;
  successUrl: string;
  cancelUrl: string;
  /** BR-U2B-14: reused for every retry of THIS specific session-creation call. */
  idempotencyKey: string;
  /** The configuration revision this purchase is bound to; recorded in the session's metadata so the session, order, snapshot and report can be tied together. */
  configurationRevision?: string;
  /** The customer-facing line item on Stripe's page. Defaults to a generic name; checkout names the project type ("Detached Garage"). */
  productName?: string;
}

const REPORT_PRODUCT_LABELS: Record<string, string> = { shed: "Shed", garage: "Detached Garage", fence: "Fence", deck: "Deck", adu: "Accessory Dwelling Unit", "property-potential": "Property Development Potential" };

/** The line-item name for a project type's report; the generic name when the type is unknown (e.g. a vacant-land request has none). */
export function reportProductName(projectType: string | null | undefined): string {
  const label = projectType ? REPORT_PRODUCT_LABELS[projectType] : undefined;
  if (projectType === "property-potential") return "Permit Preflight Property Development Potential Report";
  return label ? `Permit Preflight ${label} Screening Report` : "Permit Preflight Screening Report";
}

/** What a refund is meant to do: return exactly this amount of this order's payment. */
export interface RefundIntent {
  amountCents: number;
  orderId?: string;
  /** A refund made for a payment exception carries the exception id instead (or as well), so it can be matched to that exception. */
  exceptionId?: string;
}

/** Constructs a real Stripe-backed client. Throws immediately if no API key is available. */
export function createStripeClient(options: StripeClientOptions = {}) {
  const apiKey = options.apiKey ?? process.env["STRIPE_SECRET_KEY"];
  if (!apiKey) {
    throw new Error(
      "STRIPE_SECRET_KEY is not set. The Stripe-backed client requires a real key at construction " +
        "time - it never falls back to a fabricated response. Set it in .env (see .env.example) or " +
        "pass { apiKey } explicitly. Deterministic tests never construct this client."
    );
  }
  const stripe = new Stripe(apiKey);

  return {
    async createCheckoutSession(params: CreateCheckoutSessionParams): Promise<Stripe.Checkout.Session> {
      return stripe.checkout.sessions.create(
        {
          mode: "payment",
          client_reference_id: params.orderId,
          metadata: { orderId: params.orderId, ...(params.configurationRevision ? { configurationRevision: params.configurationRevision } : {}) },
          line_items: [
            {
              price_data: {
                currency: params.currency,
                unit_amount: params.priceCents,
                product_data: { name: params.productName ?? reportProductName(undefined) },
              },
              quantity: 1,
            },
          ],
          success_url: params.successUrl,
          cancel_url: params.cancelUrl,
        },
        { idempotencyKey: params.idempotencyKey }
      );
    },

    /** Expires an open Checkout Session so it can no longer be paid (used when an order is retired because the purchase terms changed). Throws if the session is no longer open. */
    async expireCheckoutSession(stripeCheckoutSessionId: string): Promise<Stripe.Checkout.Session> {
      return stripe.checkout.sessions.expire(stripeCheckoutSessionId);
    },

    async retrieveCheckoutSession(stripeCheckoutSessionId: string): Promise<Stripe.Checkout.Session> {
      return stripe.checkout.sessions.retrieve(stripeCheckoutSessionId);
    },

    /** Verifies the webhook signature against the exact raw body Stripe requires - throws on an
     * invalid signature (BR-U2B-2/BR-U2B-4). Never parses/re-serializes the body before this call. */
    constructWebhookEvent(rawBody: string | Buffer, signature: string, webhookSecret: string): Stripe.Event {
      return stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
    },

    /** BR-U2B-5: refundIdempotencyKey MUST be the DB-persisted Order.refundIdempotencyKey - never
     * a Vercel Workflow step's stepId (see order-payment/repository.ts's processRefund). */
    async createRefund(stripePaymentIntentId: string, refundIdempotencyKey: string, intent?: RefundIntent): Promise<Stripe.Refund> {
      // The intended amount and order are sent with the request: Stripe then refunds exactly that, and the refund carries the order id so a later confirmation can be matched to this order and no other.
      return stripe.refunds.create(
        { payment_intent: stripePaymentIntentId, ...(intent ? { amount: intent.amountCents, metadata: { ...(intent.orderId ? { orderId: intent.orderId } : {}), ...(intent.exceptionId ? { exceptionId: intent.exceptionId } : {}) } } : {}) },
        { idempotencyKey: refundIdempotencyKey }
      );
    },

    /** Every refund of one payment (a payment has few): used only to adopt one unambiguous earlier attempt that cannot be replayed. */
    async listRefundsForPayment(stripePaymentIntentId: string): Promise<Stripe.Refund[]> {
      return (await stripe.refunds.list({ payment_intent: stripePaymentIntentId, limit: 20 })).data;
    },

    /** A refund's current state at Stripe - used to settle a submitted refund whose webhook never arrived. */
    async retrieveRefund(stripeRefundId: string): Promise<Stripe.Refund> {
      return stripe.refunds.retrieve(stripeRefundId);
    },
  };
}

export type StripeClient = ReturnType<typeof createStripeClient>;
