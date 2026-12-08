/**
 * Whole-property report over real Seattle parcels: runs the REAL pipeline and the REAL purchase gate, writes each result to SWEEP_OUT, checks invariants that
 * must hold for every report, and deletes the rows it created. Reads live city and county services.
 *
 * Usage: SWEEP_PINS=pin1,pin2 SWEEP_OUT=/some/dir npx tsx scripts/property-parcel-sweep.ts
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db/client.js";
import { evidenceReportArtifacts, reportGenerationJobs, screeningRequests } from "../src/db/schema.js";
import { createReportGenerationJob, claimQueuedJob } from "../src/report-generation-job/repository.js";
import { GenerationAuthorizationType } from "../src/screening-request/authorization.js";
import { runReportGenerationPipeline } from "../src/report-generation-orchestrator/pipeline.js";
import { checkParcelZoningEligibility } from "../src/zoning/eligibility-service.js";
import { buildPropertyPotentialView } from "../src/property-potential/view.js";
import type { PropertyPotentialResult } from "../src/property-potential/types.js";
import { snapshotDataSourceHealth, restoreDataSourceHealth } from "../tests/fixtures/data-source-health-fixture.js";

process.loadEnvFile(".env.local");

function violations(r: PropertyPotentialResult): string[] {
  const out: string[] = [];
  const text = JSON.stringify(buildPropertyPotentialView(r));
  for (const bad of [/undefined/, /\bNaN\b/, /\[object/, /Nothing was charged/i, /(?<![\d.])1 times\b/, /\.\./, /\bnull\b/]) if (bad.test(text)) out.push(`text matches ${bad}`);
  for (const o of r.opportunities) {
    const strong = o.status === "STRONG_CANDIDATE";
    if (strong && r.overview.mappedConstraints.length > 0) out.push(`${o.type}: strong with a mapped critical area`);
    if (strong && (!r.overview.mappedConstraintsChecked || r.overview.undeterminedHazards)) out.push(`${o.type}: strong with unknown hazards`);
    if (strong && o.type !== "fence" && (!r.overview.existing.available || r.overview.existing.buildingCount === 0)) out.push(`${o.type}: strong with no known building`);
    if (strong && r.overview.landmarkChecked === false) out.push(`${o.type}: strong with landmark unknown`);
    if (strong && r.overview.overlayNotes.length > 0) out.push(`${o.type}: strong inside an overlay`);
    if ((o.status === "NOT_APPLICABLE" || o.status === "NOT_YET_SUPPORTED") && (o.limits.length > 0 || o.drillDown.available)) out.push(`${o.type}: unsupported but has limits or drill-down`);
    for (const f of [...o.favorable, ...o.constraints, ...o.unresolved]) if (f.ruleId && !f.citation && !/lot area could not/.test(f.text)) out.push(`${o.type}: rule fact without citation: ${f.text.slice(0, 60)}`);
    for (const l of o.limits) if (!l.citation) out.push(`${o.type}: limit without citation: ${l.label}`);
  }
  return out;
}

async function main() {
  const pins = (process.env["SWEEP_PINS"] ?? "").split(",").filter(Boolean);
  const dir = process.env["SWEEP_OUT"];
  if (pins.length === 0 || !dir) throw new Error("Set SWEEP_PINS and SWEEP_OUT");
  mkdirSync(dir, { recursive: true });
  const db = getDb();
  const health = await snapshotDataSourceHealth(db, ["king-county-parcel-polygon", "seattle-building-outlines", "seattle-eca", "seattle-zoning", "seattle-landmarks", "seattle-frequent-transit"]);
  try {
    for (const pin of pins) {
      let id: string | undefined;
      const started = Date.now();
      try {
        const gate = await checkParcelZoningEligibility(db, pin);
        const sold = gate.propertyPotential.eligible;
        const snapshot = { workflowType: "EXISTING_PROPERTY", confirmedParcelId: pin, projectType: "property-potential", projectDetails: {} };
        const [row] = await db.insert(screeningRequests).values({ workflowType: "EXISTING_PROPERTY", projectType: "property-potential", projectDetails: {}, confirmedParcelId: pin, snapshot } as never).returning({ id: screeningRequests.id });
        id = row!.id;
        const job = await createReportGenerationJob(db, id, { type: GenerationAuthorizationType.INTERNAL_PROTOTYPE, screeningRequestId: id, authorizedBy: "property-parcel-sweep", authorizedAt: new Date().toISOString() });
        const claimed = await claimQueuedJob(db, job.id);
        await runReportGenerationPipeline(db, claimed!);
        const [done] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.id, job.id));
        const [artifact] = done?.evidenceReportArtifactId ? await db.select().from(evidenceReportArtifacts).where(eq(evidenceReportArtifacts.id, done.evidenceReportArtifactId)) : [];
        const result = (artifact?.evidence as { factType: string; value: unknown }[] | undefined)?.find((e) => e.factType === "property-potential")?.value as PropertyPotentialResult | undefined;
        writeFileSync(`${dir}/${pin}.json`, JSON.stringify({ pin, sold, gate: gate.propertyPotential, state: done?.state, result }, null, 1));
        const o = result?.overview;
        console.log([pin, sold ? "SOLD" : "refused", done?.state, `${Math.round((Date.now() - started) / 100) / 10}s`, o ? o.zoning.designations.map((d) => `${d.label} ${Math.round(d.share * 100)}%`).join("+") : "-", o ? `lot ${Math.round(o.lotAreaSqFt ?? 0)} bld ${o.existing.buildingCount ?? "?"}/${o.existing.mappedCoveragePercent ?? "?"}% eca ${o.mappedConstraints.length}${o.undeterminedHazards ? `+${o.undeterminedHazards.names.length}?` : ""} ovl ${o.overlayNotes.length}` : "", result ? result.opportunities.map((x) => `${x.type}:${x.status.split("_")[0]}`).join(" ") : ""].join(" | "));
        if (result) for (const v of violations(result)) console.log(`   VIOLATION ${v}`);
      } catch (error) {
        console.log(`${pin} | ERROR ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        if (id) {
          await db.delete(evidenceReportArtifacts).where(eq(evidenceReportArtifacts.screeningRequestId, id));
          await db.delete(reportGenerationJobs).where(eq(reportGenerationJobs.screeningRequestId, id));
          await db.delete(screeningRequests).where(eq(screeningRequests.id, id));
        }
      }
    }
  } finally {
    await restoreDataSourceHealth(db, health);
  }
}

await main();
