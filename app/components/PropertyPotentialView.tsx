import { Badge } from "./ui/Badge.js";
import { Card } from "./ui/Card.js";
import { PROPERTY_POTENTIAL_HEADINGS as H, buildPropertyPotentialView, type FactGroupView, type OpportunityView } from "../../src/property-potential/view.js";
import type { PropertyPotentialResult } from "../../src/property-potential/types.js";

/**
 * The whole-property report: overview -> opportunities (ADU first and prominent) -> constraints -> what to verify -> what is not covered. Presentational: it renders
 * the stored result through the same view model the PDF uses, and never recomputes anything. The per-opportunity "rules that apply here" and the link to screen a
 * specific design reuse the existing project screening rather than duplicating its report.
 */

const GROUP_MARK: Record<FactGroupView["kind"], string> = { favorable: "border-emerald-500", constraints: "border-amber-500", unresolved: "border-slate-300" };

function Groups({ groups }: { groups: FactGroupView[] }) {
  return (
    <div className="mt-3 space-y-3">
      {groups.map((g) => (
        <div key={g.kind}>
          <h5 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{g.heading}</h5>
          <ul className="mt-1 space-y-1.5">
            {g.items.map((f, i) => (
              <li key={i} className={`border-l-4 pl-3 text-sm text-slate-700 ${GROUP_MARK[g.kind]}`}>
                {f.text}
                {f.citation && <span className="ml-1 text-xs text-slate-400">({f.citation})</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function Limits({ o }: { o: OpportunityView }) {
  if (o.limits.length === 0) return null;
  return (
    <details className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium text-slate-800">{H.rules}</summary>
      <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[minmax(0,14rem)_1fr]">
        {o.limits.map((l, i) => (
          <div key={i} className="contents">
            <dt className="text-slate-500">
              {l.label}
              {l.placementDependent ? " *" : ""}
            </dt>
            <dd className="text-slate-900">
              {l.value}
              {l.citation && <span className="ml-1 text-xs text-slate-400">({l.citation})</span>}
            </dd>
          </div>
        ))}
      </dl>
      {o.limits.some((l) => l.placementDependent) && <p className="mt-2 text-xs text-slate-500">{H.placementNote}</p>}
    </details>
  );
}

function DrillDown({ o }: { o: OpportunityView }) {
  if (!o.drillDown.available || !o.drillDown.href) return null;
  return (
    <p className="mt-3">
      <a href={o.drillDown.href} className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 shadow-sm hover:bg-slate-50">
        {o.drillDown.label} &rarr;
      </a>
    </p>
  );
}

/** A lower-value accessory project: one line (title, status, summary) until opened, so the ADU is never buried beneath it. */
function CompactOpportunity({ o }: { o: OpportunityView }) {
  return (
    <details data-opportunity={o.type} className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <summary className="cursor-pointer list-none">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-base font-semibold text-slate-900">{o.title}</span>
          <Badge tone={o.tone}>{o.statusLabel}</Badge>
          <span className="text-xs text-slate-400">Show details</span>
        </span>
        <span className="mt-1 block text-sm text-slate-600">{o.summary}</span>
      </summary>
      <Groups groups={o.groups} />
      <Limits o={o} />
      <DrillDown o={o} />
    </details>
  );
}

function OpportunityCard({ o, lead }: { o: OpportunityView; lead?: boolean }) {
  return (
    <Card className={lead ? "border-indigo-200 ring-1 ring-indigo-100" : undefined} data-opportunity={o.type}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className={lead ? "text-lg font-semibold text-slate-900" : "text-base font-semibold text-slate-900"}>{o.title}</h4>
        <Badge tone={o.tone}>{o.statusLabel}</Badge>
      </div>
      <p className="mt-2 text-sm text-slate-700">{o.summary}</p>
      <Groups groups={o.groups} />
      <Limits o={o} />
      <DrillDown o={o} />
    </Card>
  );
}

export function PropertyPotentialView({ result }: { result: PropertyPotentialResult }) {
  const view = buildPropertyPotentialView(result);
  return (
    <div data-testid="property-potential" className="mb-8 space-y-8">
      <section aria-label={H.title}>
        <Card className="bg-slate-50">
          <h3 className="text-base font-semibold text-slate-900">{H.title}</h3>
          <dl className="mt-3 space-y-2 text-sm">
            {view.headline.map((h) => (
              <div key={h.label}>
                <dt className="font-semibold text-slate-900">{h.label}</dt>
                <dd className="text-slate-700">
                  {h.text}
                  {h.items && (
                    <ol className="mt-1 list-decimal space-y-1 pl-5">
                      {h.items.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ol>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </Card>
      </section>

      <section aria-label={H.overview}>
        <h3 className="mb-3 text-base font-semibold text-slate-900">{H.overview}</h3>
        <Card>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-[minmax(0,12rem)_1fr]">
            {view.overview.map((r) => (
              <div key={r.label} className="contents">
                <dt className="text-slate-500">{r.label}</dt>
                <dd className="text-slate-900">{r.value}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </section>

      <section aria-label={H.opportunities}>
        <h3 className="mb-3 text-base font-semibold text-slate-900">{H.opportunities}</h3>
        <div className="flex flex-col gap-4">
          {view.lead && <OpportunityCard o={view.lead} lead />}
          {view.others.length > 0 && <h4 className="mt-2 text-sm font-semibold uppercase tracking-wide text-slate-500">{H.otherOpportunities}</h4>}
          {view.others.map((o) => (
            <CompactOpportunity key={o.type} o={o} />
          ))}
        </div>
      </section>

      {view.propertyConstraints.length > 0 && (
        <section aria-label={H.constraints}>
          <h3 className="mb-3 text-base font-semibold text-slate-900">{H.constraints}</h3>
          <ul className="space-y-2">
            {view.propertyConstraints.map((f, i) => (
              <li key={i} role="note" className="rounded-xl border-l-4 border-amber-500 bg-amber-50 p-3 text-sm text-amber-900">
                {f.text}
                {f.citation && <span className="ml-1 text-xs text-amber-700">({f.citation})</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label={H.verification}>
        <h3 className="mb-3 text-base font-semibold text-slate-900">{H.verification}</h3>
        <Card>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-700">
            {view.verificationItems.map((v, i) => (
              <li key={i}>{v}</li>
            ))}
          </ol>
        </Card>
      </section>

      <section aria-label={H.limitations}>
        <h3 className="mb-3 text-base font-semibold text-slate-900">{H.limitations}</h3>
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">
          {view.coverageLimitations.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
