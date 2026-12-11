/**
 * Closes a payment exception a person has dealt with (refunded in the Stripe dashboard, matched to an order by hand, and so on).
 *   npx tsx scripts/resolve-payment-exception.ts <exceptionId> "<what was done>"
 * The note is required and stored with the exception. Resolving is deliberately not an HTTP action.
 */
import { getDb } from "../src/db/client.js";
import { resolvePaymentExceptionManually } from "../src/order-payment/exceptions.js";

const [, , id, note] = process.argv;
if (!id || !note) {
  console.error('Usage: npx tsx scripts/resolve-payment-exception.ts <exceptionId> "<what was done>"');
  process.exit(2);
}
const resolved = await resolvePaymentExceptionManually(getDb(), id, note);
console.log(resolved ? `Resolved ${id}.` : `No unresolved exception ${id}.`);
process.exit(resolved ? 0 : 1);
