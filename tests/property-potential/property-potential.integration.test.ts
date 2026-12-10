/**
 * Whole-property report through the REAL pipeline against real parcels and the REAL ACTIVE rules: it completes, composes the existing rules (no rule of its own),
 * keeps property-level facts apart from placement-level limits, puts the ADU first, and the web report and PDF carry the same content.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq, inArray } from "drizzle-orm";
import { getDb, type Db } from "../../src/db/client.js";
import { evidenceReportArtifacts, regulatoryRules, reportGenerationJobs, screeningRequests } from "../../src/db/schema.js";
import type { EvidenceReportArtifactRow } from "../../src/db/schema.js";
import { createReportGenerationJob, claimQueuedJob } from "../../src/report-generation-job/repository.js";
import { GenerationAuthorizationType } from "../../src/screening-request/authorization.js";
import { runReportGenerationPipeline } from "../../src/report-generation-orchestrator/pipeline.js";
import { renderReportHtml } from "../../src/report-pdf-rendering/render.js";
import { ReportView } from "../../app/components/ReportView.js";
import { buildPropertyPotentialView, isPropertyPotentialResult } from "../../src/property-potential/view.js";
import type { PropertyPotentialResult } from "../../src/property-potential/types.js";
import { snapshotDataSourceHealth, restoreDataSourceHealth, type DataSourceHealthSnapshot } from "../fixtures/data-source-health-fixture.js";

const hasDb = Boolean(process.env["DATABASE_URL"]);
const HEALTH = ["king-county-parcel-polygon", "seattle-building-outlines", "seattle-eca", "seattle-zoning", "seattle-landmarks", "seattle-frequent-transit"];
const NR = "1498301270";
const LR1 = "3298700485";
const norm = (h: string) => h.replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/[–—]/g, "-").replace(/\s+/g, " ");

// Each case runs the real pipeline against live city and county services, which can take longer than the default 5 s on a slow response.
describe.skipIf(!hasDb)("Property development potential - real pipeline, real rules", { timeout: 60_000 }, () => {
  let db: Db;
  const created: string[] = [];
  let health: DataSourceHealthSnapshot;
  beforeAll(async () => {
    db = getDb();
    health = await snapshotDataSourceHealth(db, HEALTH);
  });
  afterAll(async () => {
    try {
      for (const id of created) {
        await db.delete(evidenceReportArtifacts).where(eq(evidenceReportArtifacts.screeningRequestId, id));
        await db.delete(reportGenerationJobs).where(eq(reportGenerationJobs.screeningRequestId, id));
        await db.delete(screeningRequests).where(eq(screeningRequests.id, id));
      }
    } finally {
      await restoreDataSourceHealth(db, health);
    }
  });

  async function run(parcel: string) {
    const snapshot = { workflowType: "EXISTING_PROPERTY", confirmedParcelId: parcel, projectType: "property-potential", projectDetails: {} };
    const [row] = await db.insert(screeningRequests).values({ workflowType: "EXISTING_PROPERTY", projectType: "property-potential", projectDetails: {}, confirmedParcelId: parcel, snapshot } as never).returning({ id: screeningRequests.id });
    created.push(row!.id);
    const job = await createReportGenerationJob(db, row!.id, { type: GenerationAuthorizationType.INTERNAL_PROTOTYPE, screeningRequestId: row!.id, authorizedBy: "property-potential-smoke", authorizedAt: new Date().toISOString() });
    const claimed = await claimQueuedJob(db, job.id);
    await runReportGenerationPipeline(db, claimed!);
    const [finished] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.id, job.id));
    expect(finished!.state).toBe("COMPLETE");
    const [artifact] = await db.select().from(evidenceReportArtifacts).where(eq(evidenceReportArtifacts.id, finished!.evidenceReportArtifactId!));
    const entry = (artifact!.evidence as { factType: string; value: unknown }[]).find((e) => e.factType === "property-potential");
    expect(isPropertyPotentialResult(entry?.value)).toBe(true);
    const result = entry!.value as PropertyPotentialResult;
    const report = { id: artifact!.id, findings: artifact!.findings, evidence: artifact!.evidence, explanation: null, generatedAt: new Date().toISOString() };
    const web = norm(renderToStaticMarkup(createElement(ReportView, { report: report as never })));
    const pdf = norm(renderReportHtml(artifact as unknown as EvidenceReportArtifactRow));
    return { artifact: artifact!, result, web, pdf };
  }

  it.each([["Neighborhood Residential", NR], ["Lowrise 1 (the founder's parcel)", LR1]])("%s: completes, ADU first, rules are ACTIVE rows, no findings or model explanation", async (_name, parcel) => {
    const { artifact, result } = await run(parcel);
    expect(result.parcelId).toBe(parcel);
    expect(result.opportunities.map((o) => o.type)).toEqual(["adu", "garage", "shed", "deck", "fence"]);
    expect(artifact.findings).toEqual([]);
    expect(artifact.explanation).toBeNull();
    expect(result.ruleVersionsUsed.length).toBeGreaterThan(0);
    expect(artifact.ruleVersionsUsed).toEqual(result.ruleVersionsUsed);
    const rows = await db.select({ id: regulatoryRules.id, state: regulatoryRules.lifecycleState }).from(regulatoryRules).where(inArray(regulatoryRules.id, result.ruleVersionsUsed));
    expect(rows).toHaveLength(result.ruleVersionsUsed.length);
    expect(rows.every((r) => r.state === "ACTIVE")).toBe(true);
    // Property-level facts are real: a lot area and mapped buildings (these parcels have houses).
    expect(result.overview.lotAreaSqFt).toBeGreaterThan(500);
    expect(result.overview.existing.available).toBe(true);
    expect(result.overview.existing.buildingCount).toBeGreaterThan(0);
  });

  it("placement-dependent standards are shown as limits, never judged; every unresolved item is stated once", async () => {
    const { result } = await run(NR);
    const adu = result.opportunities[0]!;
    expect(adu.limits.some((l) => l.placementDependent)).toBe(true);
    // Stated once for the whole report (and flagged on each limit), not repeated under every opportunity.
    expect(result.verificationItems.filter((v) => /screen that specific design/.test(v))).toHaveLength(1);
    expect(result.coverageLimitations.some((l) => /depend on exactly where a structure would stand/.test(l))).toBe(true);
    expect(result.opportunities.some((o) => o.unresolved.some((f) => /depends on exactly where/.test(f.text)))).toBe(false);
    // No finding of a setback or separation result exists anywhere: only limits.
    for (const o of result.opportunities) for (const f of [...o.favorable, ...o.constraints]) expect(f.text).not.toMatch(/is \d+(\.\d+)? ft from the/);
    expect(new Set(result.verificationItems).size).toBe(result.verificationItems.length);
  });

  it("when the zoning cannot be read at all, the job fails (so a paid order is refunded) and no empty report is produced", async () => {
    const snapshot = { workflowType: "EXISTING_PROPERTY", confirmedParcelId: "0000000000", projectType: "property-potential", projectDetails: {} };
    const [row] = await db.insert(screeningRequests).values({ workflowType: "EXISTING_PROPERTY", projectType: "property-potential", projectDetails: {}, confirmedParcelId: "0000000000", snapshot } as never).returning({ id: screeningRequests.id });
    created.push(row!.id);
    const job = await createReportGenerationJob(db, row!.id, { type: GenerationAuthorizationType.INTERNAL_PROTOTYPE, screeningRequestId: row!.id, authorizedBy: "property-potential-smoke", authorizedAt: new Date().toISOString() });
    await runReportGenerationPipeline(db, (await claimQueuedJob(db, job.id))!);
    const [finished] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.id, job.id));
    expect(finished!.state).toBe("FAILED");
    expect(finished!.evidenceReportArtifactId).toBeNull();
    expect(await db.select().from(evidenceReportArtifacts).where(eq(evidenceReportArtifacts.screeningRequestId, row!.id))).toHaveLength(0);
  });

  it("generation re-checks the sale: a property that is not a home when the report is made, or the report being switched off, fails the job (a paid order is refunded) and produces nothing", async () => {
    const attempt = async (parcel: string) => {
      const snapshot = { workflowType: "EXISTING_PROPERTY", confirmedParcelId: parcel, projectType: "property-potential", projectDetails: {} };
      const [row] = await db.insert(screeningRequests).values({ workflowType: "EXISTING_PROPERTY", projectType: "property-potential", projectDetails: {}, confirmedParcelId: parcel, snapshot } as never).returning({ id: screeningRequests.id });
      created.push(row!.id);
      const job = await createReportGenerationJob(db, row!.id, { type: GenerationAuthorizationType.INTERNAL_PROTOTYPE, screeningRequestId: row!.id, authorizedBy: "property-potential-recheck", authorizedAt: new Date().toISOString() });
      await runReportGenerationPipeline(db, (await claimQueuedJob(db, job.id))!);
      const [finished] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.id, job.id));
      return finished!;
    };
    // A condominium (King County: "Condominium(Residential)").
    const condo = await attempt("2363000000");
    expect(condo.state).toBe("FAILED");
    expect(condo.evidenceReportArtifactId).toBeNull();
    // A home, with the report switched off (production, flag unset) after a session was issued.
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PROPERTY_POTENTIAL_ENABLED", "");
    try {
      const off = await attempt(NR);
      expect(off.state).toBe("FAILED");
      expect(off.evidenceReportArtifactId).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("the web report and the PDF carry the same property report: every heading, status, summary, fact, limit and citation", async () => {
    const { result, web, pdf } = await run(LR1);
    const view = buildPropertyPotentialView(result);
    const pieces = [
      view.title,
      ...view.headline.flatMap((h) => [h.label, ...(h.text ? [h.text] : []), ...(h.items ?? [])]),
      ...view.overview.flatMap((r) => [r.label, r.value]),
      ...[view.lead!, ...view.others].flatMap((o) => [o.title, o.statusLabel, o.summary, ...o.groups.flatMap((g) => [g.heading, ...g.items.flatMap((i) => [i.text, ...(i.citation ? [i.citation] : [])])]), ...o.limits.flatMap((l) => [l.label, l.value, ...(l.citation ? [l.citation] : [])])]),
      ...view.propertyConstraints.flatMap((f) => [f.text, ...(f.citation ? [f.citation] : [])]),
      ...view.verificationItems,
      ...view.coverageLimitations,
    ];
    for (const p of pieces) {
      expect(web, `web: ${p.slice(0, 60)}`).toContain(norm(p));
      expect(pdf, `pdf: ${p.slice(0, 60)}`).toContain(norm(p));
    }
    // ADU leads in both, and the drill-down link keeps the parcel.
    expect(web.indexOf("Accessory dwelling unit")).toBeLessThan(web.indexOf("Detached garage"));
    expect(pdf.indexOf("Accessory dwelling unit")).toBeLessThan(pdf.indexOf("Detached garage"));
  });
});
