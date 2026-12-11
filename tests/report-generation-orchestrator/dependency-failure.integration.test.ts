/**
 * Every live screening, with each outside data source failing in turn, through the real pipeline. What must hold: a failed lookup is said on the web report and
 * the PDF, in words that name what could not be checked; it is never read as the absence of a restriction.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { getDb, type Db } from "../../src/db/client.js";
import { evidenceReportArtifacts, reportGenerationJobs, screeningRequests } from "../../src/db/schema.js";
import type { EvidenceReportArtifactRow } from "../../src/db/schema.js";
import { createReportGenerationJob, claimQueuedJob } from "../../src/report-generation-job/repository.js";
import { GenerationAuthorizationType } from "../../src/screening-request/authorization.js";
import { runReportGenerationPipeline } from "../../src/report-generation-orchestrator/pipeline.js";
import { renderReportHtml } from "../../src/report-pdf-rendering/render.js";
import { ReportView } from "../../app/components/ReportView.js";
import { snapshotDataSourceHealth, restoreDataSourceHealth, type DataSourceHealthSnapshot } from "../fixtures/data-source-health-fixture.js";

const hasDb = Boolean(process.env["DATABASE_URL"]);
const HEALTH = ["king-county-parcel-polygon", "seattle-building-outlines", "seattle-eca", "seattle-zoning", "seattle-landmarks", "seattle-frequent-transit"];
const NR = "1498301270";
/** A Neighborhood Residential lot with no mapped critical area: a failed hazard lookup here must not look like this clean result. */
const CLEAN = "7977200030";
const ROLES = { method: "USER_INDICATED", status: "ASSIGNED", frontEdgeRef: "edge-3", rearEdgeRef: "edge-1", sideEdgeRefs: ["edge-0", "edge-2"], multipleFrontageAnswer: "NO" };
const BACK_YARD = { anchor: { lat: 47.586094007341046, lng: -122.3116149461082 }, orientationDeg: 0 };
const HOUSE = { status: "SELECTED", outlineId: "1270857812", method: "USER_CONFIRMED" };
const PLACED = { proposedPlacement: BACK_YARD, lotLineRoleAssignment: ROLES, primaryDwellingSelection: HOUSE };

const PRODUCTS: Record<string, { projectType: string; details: Record<string, unknown> }> = {
  shed: { projectType: "shed", details: { widthFt: 8, depthFt: 10, heightFt: 8, alleyAdjacent: false, ...PLACED } },
  garage: { projectType: "garage", details: { widthFt: 12, depthFt: 20, heightFt: 10, alleyAdjacent: false, existingStructuresFootprintSqFt: 1200, ...PLACED } },
  fence: { projectType: "fence", details: { heightFt: 6, locations: ["FRONT_SETBACK", "OTHER_SIDE_OR_REAR_SETBACK"], siteSlopes: false, wallRelation: "NONE", hasMasonryOrConcreteAbove6Ft: false } },
  deck: { projectType: "deck", details: { heightAboveGradeIn: 40, widthFt: 10, depthFt: 12, attachment: "DETACHED", buildingRelation: "OPEN_GROUND_BELOW", setbackLocations: ["SIDE_SETBACK"] } },
  "adu-detached": { projectType: "adu", details: { aduType: "DETACHED_NEW", widthFt: 16, depthFt: 20, stories: 1, bedrooms: 1, heightFt: 15, alleyAdjacent: false, existingPrincipalDwellingUnits: 1, existingAduCount: 0, ...PLACED } },
  "adu-attached": { projectType: "adu", details: { aduType: "ATTACHED_TO_HOUSE", bedrooms: 1, grossFloorAreaSqFt: 600, includesAddition: false, existingPrincipalDwellingUnits: 1, existingAduCount: 0 } },
};
const SOURCES: Record<string, RegExp> = {
  none: /$^/,
  "parcel boundary": /KingCo_Parcels/,
  "building outlines": /Building_Outlines/,
  "all critical-area maps": /Environmentally_Critical_Area|ECA_/,
  zoning: /Current_Land_Use_Zoning/,
  landmarks: /\/Landmarks\//,
  "transit area": /SDCI_Transit_Stop_Walksheds/,
};
/** Which sources each product reads: a failure injected here must reach at least one request, or the case is not testing what it claims. */
const READS: Record<string, string[]> = {
  shed: ["parcel boundary", "building outlines", "all critical-area maps", "zoning", "landmarks"],
  garage: ["parcel boundary", "building outlines", "all critical-area maps", "zoning", "landmarks"],
  fence: ["parcel boundary", "all critical-area maps", "zoning", "landmarks"],
  deck: ["parcel boundary", "all critical-area maps", "zoning", "landmarks"],
  "adu-detached": ["parcel boundary", "building outlines", "all critical-area maps", "zoning", "landmarks", "transit area"],
  "adu-attached": ["parcel boundary", "all critical-area maps", "zoning", "landmarks"],
};
const text = (h: string) => h.replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe.skipIf(!hasDb)("live screenings with a data source failing", () => {
  let db: Db;
  let health: DataSourceHealthSnapshot;
  const created: string[] = [];
  const realFetch = globalThis.fetch;
  beforeAll(async () => {
    db = getDb();
    health = await snapshotDataSourceHealth(db, HEALTH);
  });
  afterAll(async () => {
    globalThis.fetch = realFetch;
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

  /** One run; a job that FAILED while the injected source is not zoning (a live source stumbling mid-run, which the zoning guard correctly turns into a refund) is retried, up to three times. */
  async function generate(product: string, source: string, parcel: string = NR) {
    let run = await generateOnce(product, source, parcel);
    for (let attempt = 1; attempt < 3 && run.state === "FAILED" && source !== "zoning" && source !== "none-expected-fail"; attempt++) run = await generateOnce(product, source, parcel);
    return run;
  }

  async function generateOnce(product: string, source: string, parcel: string = NR) {
    const { projectType, details } = PRODUCTS[product]!;
    const snapshot = { workflowType: "EXISTING_PROPERTY", confirmedParcelId: parcel, projectType, projectDetails: details };
    const [row] = await db.insert(screeningRequests).values({ workflowType: "EXISTING_PROPERTY", projectType, projectDetails: details, confirmedParcelId: parcel, snapshot } as never).returning({ id: screeningRequests.id });
    created.push(row!.id);
    const job = await createReportGenerationJob(db, row!.id, { type: GenerationAuthorizationType.INTERNAL_PROTOTYPE, screeningRequestId: row!.id, authorizedBy: "dependency-failure", authorizedAt: new Date().toISOString() });
    const claimed = await claimQueuedJob(db, job.id);
    const blocked = SOURCES[source]!;
    let failed = 0;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input instanceof Request ? input.url : input);
      if (blocked.test(url)) {
        failed++;
        return new Response("{}", { status: 503, statusText: "Service Unavailable" });
      }
      return realFetch(input, init);
    }) as typeof fetch;
    try {
      await runReportGenerationPipeline(db, claimed!);
    } finally {
      globalThis.fetch = realFetch;
    }
    const [done] = await db.select().from(reportGenerationJobs).where(eq(reportGenerationJobs.id, job.id));
    if (!done!.evidenceReportArtifactId) return { state: done!.state, failed, findings: [] as { subject: string; classification: string; complianceOutcome?: string; explanationBasis: string }[], web: "", pdf: "", uncovered: [] as string[] };
    const [artifact] = await db.select().from(evidenceReportArtifacts).where(eq(evidenceReportArtifacts.id, done!.evidenceReportArtifactId));
    const report = { id: artifact!.id, findings: artifact!.findings, evidence: artifact!.evidence, explanation: null, generatedAt: new Date().toISOString() };
    const uncovered = ((artifact!.evidence as { factType: string; value: unknown }[]).find((e) => e.factType === "uncovered-constraint-types")?.value as string[] | undefined) ?? [];
    return {
      state: done!.state,
      failed,
      findings: artifact!.findings as { subject: string; classification: string; complianceOutcome?: string; explanationBasis: string }[],
      web: text(renderToStaticMarkup(createElement(ReportView, { report: report as never }))),
      pdf: text(renderReportHtml(artifact as unknown as EvidenceReportArtifactRow)),
      uncovered,
    };
  }

  type Run = Awaited<ReturnType<typeof generate>>;
  /** A failed job is refunded rather than delivered; anything delivered must say what was not checked, on both formats. */
  const says = (r: Run, phrase: RegExp) => {
    const why = `${phrase} not found; uncovered constraint types: [${r.uncovered.join(", ")}]; findings: ${r.findings.map((f) => `${f.subject}[${f.classification}]: ${f.explanationBasis.slice(0, 90)}`).join(" | ")}`;
    expect(r.web, why).toMatch(phrase);
    expect(r.pdf, why).toMatch(phrase);
  };

  it.each(Object.keys(PRODUCTS))("%s: every failed source is said, and none reads as the absence of a restriction", async (product) => {
    // A baseline is only a baseline if nothing failed on its own: these services are live, and one that stumbles mid-run is (correctly) said in that report. Retry a polluted baseline.
    const POLLUTED = /did not answer|could not be read|Landmark status could not be checked/;
    let baseline = await generate(product, "none");
    for (let attempt = 1; attempt < 3 && (baseline.state !== "COMPLETE" || POLLUTED.test(baseline.web)); attempt++) baseline = await generate(product, "none");
    expect(baseline.state).toBe("COMPLETE");
    expect(baseline.web, "the baseline report still shows a live source failing after three tries").not.toMatch(POLLUTED);
    // Every screening checks the mapped critical areas (a garage did not, until 2026-12-08).
    expect(baseline.web).toContain("Mapped Environmental / Site Constraints");
    // This lot has mapped steep slope: whatever the web report says about it, the PDF says too.
    if (baseline.web.includes("MAPPED INTERSECTION")) expect(baseline.pdf).toMatch(/steep.slope/i);

    for (const source of Object.keys(SOURCES).filter((s) => s !== "none")) {
      const r = await generate(product, source);
      // Founder decision 2026-12-10: where the zoning cannot be read after payment, fence, deck and ADU jobs fail (a paid order is refunded) and deliver no report.
      // Shed and garage jobs have always failed (and a paid order refunded) when the parcel boundary cannot be read: nothing positional can be evaluated.
      if (source === "parcel boundary" && /^(shed|garage)/.test(product)) {
        expect(r.state, `${product}/${source}`).toBe("FAILED");
        expect(r.web, `${product}/${source}`).toBe("");
        continue;
      }
      if ((source === "zoning" || source === "parcel boundary") && /^(fence|deck|adu)/.test(product)) {
        expect(r.state, `${product}/${source}`).toBe("FAILED");
        expect(r.web, `${product}/${source}`).toBe("");
        continue;
      }
      // The case must have injected a failure, and the report must have been produced: neither may pass by being skipped.
      expect(r.failed > 0, `${product}/${source}: no request was failed (fixture mismatch)`).toBe(READS[product]!.includes(source));
      if (r.failed === 0) continue;
      expect(r.state, `${product}/${source}`).toBe("COMPLETE");
      const knownPass = r.findings.filter((f) => f.classification === "KNOWN" && f.complianceOutcome === "PASS").map((f) => f.subject);
      if (source === "landmarks") says(r, /Landmark status could not be checked/);
      if (source === "zoning" || source === "parcel boundary") {
        says(r, /could not (be applied|apply this property)/i);
        expect(knownPass, `${product}/${source}`).toEqual([]);
      }
      if (source === "all critical-area maps") {
        says(r, /did not answer|could not be read/);
        expect(r.web).not.toContain("indicate this parcel may include");
        expect(r.web).not.toContain("conditions detected on this parcel");
        expect(knownPass).not.toContain("Dwelling units allowed on the lot (density)");
      }
      if (source === "building outlines") {
        expect(knownPass.filter((x) => /separation/i.test(x))).toEqual([]);
        // The lot-coverage block must not simply vanish for a shed (pass 3 finding 9).
        if (product === "shed") says(r, /Lot coverage could not be estimated for this shed/);
      }
      if (source === "transit area") expect(knownPass.every((x) => !/frequent transit/i.test(x)), `${product}/${source}`).toBe(true);
    }
  }, 900_000);

  it("a lot with nothing mapped: a failed hazard lookup never looks like that clean result", async () => {
    for (const product of ["fence", "deck", "adu-attached"]) {
      const clean = await generate(product, "none", CLEAN);
      expect(clean.web).toContain("conditions detected on this parcel");
      expect(clean.pdf).toContain("conditions detected on this parcel");
      const r = await generate(product, "all critical-area maps", CLEAN);
      expect(r.state).toBe("COMPLETE");
      says(r, /did not answer/);
      expect(r.web).not.toContain("conditions detected on this parcel");
      expect(r.pdf).not.toContain("conditions detected on this parcel");
    }
  }, 900_000);
});
