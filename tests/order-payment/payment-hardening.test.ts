/**
 * Payment hardening (founder-authorized 2026-12-11): the pure decisions. A payment is accepted only for the order's own session, amount and currency with a payment
 * attached; a refund settles an order only if it is that order's own refund; a failing reconciliation check or item never stops the ones after it.
 */

import { describe, expect, it } from "vitest";
import type Stripe from "stripe";
import { paymentMismatch, refundMismatch } from "../../src/order-payment/repository.js";
import { isolated, perItem, type ReconciliationSummary } from "../../src/checkout-fulfillment/reconciliation.js";

const order = { id: "order-1", stripeCheckoutSessionId: "cs_1", stripePaymentIntentId: "pi_1", stripeRefundId: undefined as string | undefined, priceCents: 999, currency: "usd" };
const session = (over: Partial<Stripe.Checkout.Session> = {}) => ({ id: "cs_1", status: "complete", payment_status: "paid", payment_intent: "pi_1", amount_total: 999, currency: "usd", ...over }) as Stripe.Checkout.Session;
const refund = (over: Partial<Stripe.Refund> = {}) => ({ id: "re_1", status: "succeeded", payment_intent: "pi_1", amount: 999, currency: "usd", metadata: { orderId: "order-1" }, ...over }) as unknown as Stripe.Refund;

describe("paymentMismatch - what a payment must be to confirm an order", () => {
  it("accepts the order's own session, price and currency with a payment attached (currency compared without case)", () => {
    expect(paymentMismatch(order, session())).toBeUndefined();
    expect(paymentMismatch(order, session({ currency: "USD" }))).toBeUndefined();
    expect(paymentMismatch(order, session({ payment_intent: { id: "pi_1" } as Stripe.PaymentIntent }))).toBeUndefined();
  });
  it.each([
    ["another order's session", { id: "cs_other" }, "own Checkout Session"],
    ["an unpaid session", { payment_status: "unpaid" as const }, "not paid"],
    ["no payment attached", { payment_intent: null }, "no payment"],
    ["a smaller amount", { amount_total: 100 }, "amount"],
    ["a larger amount", { amount_total: 5000 }, "amount"],
    ["no amount reported", { amount_total: null }, "amount"],
    ["a different currency", { currency: "eur" }, "currency"],
    ["no currency reported", { currency: null as unknown as string }, "currency"],
  ])("rejects %s", (_name, over, reason) => {
    expect(paymentMismatch(order, session(over as Partial<Stripe.Checkout.Session>))).toContain(reason);
  });
  it("an order with no stored session is never confirmed by an event", () => {
    expect(paymentMismatch({ ...order, stripeCheckoutSessionId: undefined }, session())).toContain("own Checkout Session");
  });
});

describe("refundMismatch - what a refund must be to settle an order", () => {
  it("accepts this order's refund before its id is recorded (by the order id it was created with) and after (by id)", () => {
    expect(refundMismatch(order, refund())).toBeUndefined();
    expect(refundMismatch({ ...order, stripeRefundId: "re_1" }, refund({ metadata: {} }))).toBeUndefined();
  });
  it.each([
    ["a refund of a different payment", { payment_intent: "pi_other" }, "different payment"],
    ["a refund that does not name the order (before its id is recorded)", { metadata: {} }, "does not name this order"],
    ["a refund that names another order", { metadata: { orderId: "order-2" } }, "does not name this order"],
    ["a partial refund of the same payment", { amount: 100 }, "amount"],
    ["a refund with no amount", { amount: undefined }, "amount"],
    ["a refund in another currency", { currency: "eur" }, "currency"],
  ])("rejects %s", (_name, over, reason) => {
    expect(refundMismatch(order, refund(over as Partial<Stripe.Refund>))).toContain(reason);
  });
  it("once the order has recorded its refund, a different refund on the same payment is not it", () => {
    expect(refundMismatch({ ...order, stripeRefundId: "re_1" }, refund({ id: "re_dashboard" }))).toContain("not the refund this order created");
  });
});

describe("reconciliation isolation - one failure never stops the rest", () => {
  const fresh = () => ({ failures: [] }) as unknown as ReconciliationSummary;
  it("a check that throws is recorded and the next check still runs", async () => {
    const summary = fresh();
    const ran: string[] = [];
    await isolated(summary, "first", async () => {
      throw new Error("boom");
    });
    await isolated(summary, "second", async () => void ran.push("second"));
    expect(ran).toEqual(["second"]);
    expect(summary.failures).toEqual(["first"]);
  });
  it("an item that throws is recorded once for its check and the other items still run", async () => {
    const summary = fresh();
    const done: string[] = [];
    for (const id of ["a", "b", "c", "d"]) {
      await perItem(summary, "refunds", id, async () => {
        if (id === "a" || id === "c") throw new Error(`workflow start failed for ${id}`);
        done.push(id);
      });
    }
    expect(done).toEqual(["b", "d"]);
    expect(summary.failures).toEqual(["refunds"]);
  });
});
