/**
 * Against the real database: a locked analytics table costs the event, never the payment. One transaction holds an exclusive lock on product_events (as a migration
 * or an operator's maintenance could); a payment-style transaction records its event inside a savepoint and must come back within the budget, still usable, with its
 * own timeout settings put back.
 */
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { withFulfillmentTransaction } from "../../src/db/client.js";
import { ANALYTICS_BUDGET_MS, recordProductEventInTransaction } from "../../src/analytics/events.js";

describe.skipIf(!process.env["DATABASE_URL"])("analytics inside a transaction against a locked table", () => {
  it("returns within the budget, loses only the event, and leaves the transaction and its settings intact", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let acquired!: () => void;
    const lockAcquired = new Promise<void>((resolve) => (acquired = resolve));
    const holder = withFulfillmentTransaction(async (tx) => {
      await tx.execute(sql`lock table product_events in access exclusive mode`);
      acquired();
      await held;
    });
    await lockAcquired;
    try {
      const started = Date.now();
      const outcome = await withFulfillmentTransaction(async (tx) => {
        const before = (await tx.execute(sql`show lock_timeout`)).rows[0] as { lock_timeout: string };
        await recordProductEventInTransaction(tx as never, { event: "checkout_completed", projectType: "adu" });
        const after = (await tx.execute(sql`show lock_timeout`)).rows[0] as { lock_timeout: string };
        const usable = (await tx.execute(sql`select 1 as one`)).rows[0] as { one: number };
        return { before: before.lock_timeout, after: after.lock_timeout, usable: usable.one, elapsedMs: Date.now() - started };
      });
      expect(outcome.elapsedMs).toBeLessThan(ANALYTICS_BUDGET_MS + 4000);
      expect(outcome.after).toBe(outcome.before);
      expect(outcome.usable).toBe(1);
    } finally {
      release();
      await holder;
    }
  }, 30_000);
});
