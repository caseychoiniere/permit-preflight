import { getDb } from "../../../../src/db/client.js";
import { listUnresolvedPaymentExceptions, paymentExceptionVisibility } from "../../../../src/order-payment/exceptions.js";

/**
 * Operational visibility into payment exceptions (founder-authorized 2026-12-11): the unresolved queue - captured payments that did not match their order, and failed or stalled refunds - with
 * counts and the age of the oldest. Read-only like every admin route here; resolving an exception is `scripts/resolve-payment-exception.ts`, never an HTTP action. Customer email is withheld.
 */
export async function GET() {
  const db = getDb();
  const [rows, visibility] = await Promise.all([listUnresolvedPaymentExceptions(db), paymentExceptionVisibility(db)]);
  return Response.json({
    visibility,
    exceptions: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      state: r.state,
      autoRefundable: r.autoRefundable,
      orderId: r.orderId,
      stripeCheckoutSessionId: r.stripeCheckoutSessionId,
      stripePaymentIntentId: r.stripePaymentIntentId,
      expectedAmountCents: r.expectedAmountCents,
      expectedCurrency: r.expectedCurrency,
      paidAmountCents: r.paidAmountCents,
      paidCurrency: r.paidCurrency,
      reason: r.reason,
      stripeRefundId: r.stripeRefundId,
      attempts: r.attempts,
      lastError: r.lastError,
      customerNotified: r.customerNotifiedAt !== null,
      detectedAt: r.detectedAt.toISOString(),
    })),
  });
}
