/**
 * DEV-ONLY: renders any STORED report artifact - the real ReportView beside the real PDF HTML - so a real generated report (a paid one, or one a script produced) can be
 * looked at in the browser without going through checkout. Returns 404 in any production build. Read-only. Open /dev/artifact-preview?id=<artifact id> while `npm run dev`
 * is running; the id is the evidence_report_artifacts id.
 */

import { notFound } from "next/navigation";
import { ReportView, type Report } from "../../components/ReportView.js";
import { getDb } from "../../../src/db/client.js";
import { getReportById } from "../../../src/evidence-report-artifact/index.js";
import { renderReportHtml } from "../../../src/report-pdf-rendering/render.js";

export const dynamic = "force-dynamic";

export default async function ArtifactPreviewPage({ searchParams }: { searchParams: Promise<{ id?: string; view?: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { id, view } = await searchParams;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return <main style={{ padding: 16 }}>Pass ?id=&lt;artifact id&gt;.</main>;
  const artifact = await getReportById(getDb(), id);
  if (!artifact) return <main style={{ padding: 16 }}>No such artifact.</main>;
  const report = { id: artifact.id, findings: artifact.findings, evidence: artifact.evidence, explanation: artifact.explanation, generatedAt: artifact.generatedAt.toISOString() };
  const pdfHtml = renderReportHtml(artifact);
  // ?view=web renders the report alone at the page's full width (the realistic customer layout); the default shows web and PDF side by side.
  if (view === "web") {
    return (
      <main className="mx-auto max-w-3xl px-4 py-8">
        <ReportView report={report as unknown as Report} pdfHref="/dev/none" />
      </main>
    );
  }
  return (
    <main style={{ padding: 16, fontFamily: "system-ui, sans-serif" }}>
      <h1>Artifact preview (dev only)</h1>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, alignItems: "start" }}>
        <section aria-label="Web report">
          <h2>Web (ReportView)</h2>
          <ReportView report={report as unknown as Report} />
        </section>
        <section aria-label="PDF HTML">
          <h2>PDF HTML (renderReportHtml)</h2>
          <iframe title="PDF HTML preview" srcDoc={pdfHtml} style={{ width: "100%", height: 1400, border: "1px solid #ccc", background: "#fff" }} />
        </section>
      </div>
    </main>
  );
}
