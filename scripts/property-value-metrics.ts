/**
 * How much the whole-property report tells one property apart from another, over the output of scripts/property-parcel-sweep.ts. Used to compare the report
 * before and after a change on the same parcels (tests/fixtures/property-value-parcels.json).
 *
 * Usage: npx tsx scripts/property-value-metrics.ts <sweep output directory>
 */
import { readdirSync, readFileSync } from "node:fs";
import { buildPropertyPotentialView } from "../src/property-potential/view.js";
import type { PropertyPotentialResult } from "../src/property-potential/types.js";

const dir = process.argv[2];
if (!dir) throw new Error("Pass the sweep output directory");
const runs = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as { sold: boolean; result?: PropertyPotentialResult });
const reports = runs.flatMap((r) => (r.result ? [r.result] : []));
const pct = (n: number, of: number = reports.length) => `${Math.round((100 * n) / of)}%`;
const statuses = (r: PropertyPotentialResult) => r.opportunities.map((o) => o.status);

const patterns = new Map<string, number>();
for (const r of reports) patterns.set(statuses(r).join("|"), (patterns.get(statuses(r).join("|")) ?? 0) + 1);

/** Sentences a customer reads, as shown (not internal fields). */
const sentences = (r: PropertyPotentialResult): string[] => {
  const out = new Set<string>();
  const walk = (x: unknown): void => {
    if (typeof x === "string") { if (x.length > 40) out.add(x); }
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === "object") Object.values(x).forEach(walk);
  };
  const view = buildPropertyPotentialView(r);
  walk([view.headline, view.lead, view.others, view.propertyConstraints, view.verificationItems, view.coverageLimitations]);
  return [...out];
};
const seen = new Map<string, number>();
const all = reports.map(sentences);
for (const s of all) for (const t of s) seen.set(t, (seen.get(t) ?? 0) + 1);
const specific = all.map((s) => s.filter((t) => seen.get(t)! <= 2).join("").length / s.join("").length).sort((a, b) => a - b);

console.log(JSON.stringify(
  {
    parcels: runs.length,
    sold: runs.filter((r) => r.sold).length,
    reports: reports.length,
    distinctStatusPatterns: patterns.size,
    mostCommonPatternShare: pct(Math.max(...patterns.values())),
    allFiveNoObstacle: pct(reports.filter((r) => statuses(r).every((s) => s === "STRONG_CANDIDATE")).length),
    reportsWhereProjectsDiffer: pct(reports.filter((r) => new Set(statuses(r)).size > 1).length),
    noProjectAffirmative: pct(reports.filter((r) => !statuses(r).some((s) => s === "STRONG_CANDIDATE" || s === "POSSIBLE_WITH_CONSTRAINTS")).length),
    aduNeedsVerification: pct(reports.filter((r) => r.opportunities[0]!.status === "REQUIRES_VERIFICATION").length),
    medianShareOfTextSpecificToTheProperty: `${Math.round(100 * specific[Math.floor(specific.length / 2)]!)}%`,
    reportsWithPlacementGuidance: "0% (none exists yet)",
  },
  null, 2
));
