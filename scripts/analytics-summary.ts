/**
 * Product analytics summary (internal): event counts and the funnel by project type and zoning family, from the internal product_events table.
 * Usage: npx tsx scripts/analytics-summary.ts [days=30]
 * The table holds only event names and coarse dimensions (no address, parcel, email, order id or IP), so nothing here is personal data.
 */
import { gte, sql } from "drizzle-orm";
import { getDb } from "../src/db/client.js";
import { productEvents } from "../src/db/schema.js";
import { PRODUCT_EVENT_NAMES } from "../src/analytics/events.js";
process.loadEnvFile(".env.local");

async function main() {
  const days = Number(process.argv[2] ?? 30);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const db = getDb();
  const rows = await db
    .select({ event: productEvents.event, projectType: productEvents.projectType, zoneFamily: productEvents.zoneFamily, coverage: productEvents.coverage, n: sql<number>`count(*)::int` })
    .from(productEvents)
    .where(gte(productEvents.occurredAt, since))
    .groupBy(productEvents.event, productEvents.projectType, productEvents.zoneFamily, productEvents.coverage);
  const total = (event: string) => rows.filter((r) => r.event === event).reduce((a, r) => a + r.n, 0);
  console.log(`Product events, last ${days} days\n`);
  for (const e of PRODUCT_EVENT_NAMES) console.log(`${e.padEnd(28)} ${String(total(e)).padStart(6)}`);
  console.log("\nBy project type (selected -> checkout started -> completed -> report ready -> PDF):");
  const types = [...new Set(rows.map((r) => r.projectType).filter((t): t is string => t !== null))].sort();
  for (const t of types) {
    const c = (e: string) => rows.filter((r) => r.event === e && r.projectType === t).reduce((a, r) => a + r.n, 0);
    console.log(`  ${t.padEnd(20)} ${c("project_type_selected")} -> ${c("checkout_started")} -> ${c("checkout_completed")} -> ${c("report_ready")} -> ${c("report_pdf_downloaded")}`);
  }
  console.log("\nParcels found by zoning family and whether Permit Preflight can assess them:");
  for (const r of rows.filter((x) => x.event === "parcel_found").sort((a, b) => b.n - a.n)) console.log(`  ${(r.zoneFamily ?? "?").padEnd(16)} ${(r.coverage ?? "?").padEnd(14)} ${r.n}`);
  console.log("\nPurchase attempts blocked by zoning (demand for coverage we do not have yet):");
  for (const r of rows.filter((x) => x.event === "checkout_started" && x.coverage !== "supported").sort((a, b) => b.n - a.n)) console.log(`  ${(r.projectType ?? "?").padEnd(20)} ${(r.zoneFamily ?? "?").padEnd(16)} ${(r.coverage ?? "?").padEnd(14)} ${r.n}`);
  process.exit(0);
}
main();
