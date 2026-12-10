import { PROPERTY_POTENTIAL_HEADINGS as H, buildPropertyPotentialView, type OpportunityView } from "../property-potential/view.js";
import type { PropertyPotentialResult } from "../property-potential/types.js";

/**
 * The PDF's whole-property report: the same sections, in the same order, from the same view model as the web report (app/components/PropertyPotentialView.tsx).
 * The "rules that apply here" table is always expanded in print. Inline styles only (the print template has no stylesheet).
 */

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const TONE_COLOR: Record<string, string> = { success: "#047857", info: "#0369a1", warning: "#b45309", danger: "#b91c1c", neutral: "#475569" };
const GROUP_BORDER = { favorable: "#059669", constraints: "#d97706", unresolved: "#cbd5e1" } as const;

function opportunityHtml(o: OpportunityView): string {
  const parts: string[] = [
    `<div data-opportunity="${o.type}" style="margin: 14px 0; padding: 10px; border: 1px solid #cbd5e1; page-break-inside: avoid;">`,
    `<h3 style="margin: 0;">${esc(o.title)} <span style="font-size: 12px; color: ${TONE_COLOR[o.tone]}; border: 1px solid ${TONE_COLOR[o.tone]}; padding: 1px 6px; border-radius: 10px;">${esc(o.statusLabel)}</span></h3>`,
    `<p>${esc(o.summary)}</p>`,
  ];
  for (const g of o.groups) {
    parts.push(`<p style="margin: 8px 0 2px; font-size: 11px; font-weight: bold; text-transform: uppercase; color: #64748b;">${esc(g.heading)}</p>`, '<ul style="list-style: none; padding-left: 0; margin: 0;">');
    for (const f of g.items) parts.push(`<li style="border-left: 4px solid ${GROUP_BORDER[g.kind]}; padding-left: 8px; margin-bottom: 4px;">${esc(f.text)}${f.citation ? ` <small style="color: #94a3b8;">(${esc(f.citation)})</small>` : ""}</li>`);
    parts.push("</ul>");
  }
  if (o.limits.length > 0) {
    parts.push(`<p style="margin: 8px 0 2px; font-size: 11px; font-weight: bold; text-transform: uppercase; color: #64748b;">${esc(H.rules)}</p>`, '<table style="border-collapse: collapse; font-size: 13px;">');
    for (const l of o.limits) parts.push(`<tr><td style="padding: 2px 12px 2px 0; color: #64748b; vertical-align: top;">${esc(l.label)}${l.placementDependent ? " *" : ""}</td><td>${esc(l.value)}${l.citation ? ` <small style="color: #94a3b8;">(${esc(l.citation)})</small>` : ""}</td></tr>`);
    parts.push("</table>");
    if (o.limits.some((l) => l.placementDependent)) parts.push(`<p><small style="color: #64748b;">${esc(H.placementNote)}</small></p>`);
  }
  // The web report links to the project screening; a PDF cannot act on a link, so it says how to take the same step.
  if (o.drillDown.available && o.drillDown.href) {
    const pin = new URL(o.drillDown.href, "https://permit-preflight.invalid").searchParams.get("parcel");
    parts.push(`<p><strong>Next step:</strong> ${esc(o.drillDown.label)}. At Permit Preflight, enter this property${pin ? ` (parcel ${esc(pin)})` : ""} and choose ${esc(o.title)}.</p>`);
  }
  parts.push("</div>");
  return parts.join("\n");
}

export function propertyPotentialHtml(result: PropertyPotentialResult): string {
  const v = buildPropertyPotentialView(result);
  const parts: string[] = [
    `<h2>${esc(H.title)}</h2>`,
    '<div style="background: #f1f5f9; padding: 8px 12px;">' + v.headline
        .map((h) => `<p style="margin: 4px 0;"><strong>${esc(h.label)}.</strong> ${h.text ? esc(h.text) : ""}</p>${h.items ? `<ol style="margin: 2px 0;">${h.items.map((i) => `<li>${esc(i)}</li>`).join("")}</ol>` : ""}`)
        .join("") + "</div>",
    `<h3>${esc(H.overview)}</h3>`,
    '<table style="border-collapse: collapse; font-size: 13px;">' + v.overview.map((r) => `<tr><td style="padding: 2px 16px 2px 0; color: #64748b; vertical-align: top;">${esc(r.label)}</td><td>${esc(r.value)}</td></tr>`).join("") + "</table>",
    `<h3>${esc(H.opportunities)}</h3>`,
    ...(v.lead ? [opportunityHtml(v.lead)] : []),
    ...(v.others.length > 0 ? [`<p style="font-size: 12px; font-weight: bold; text-transform: uppercase; color: #64748b;">${esc(H.otherOpportunities)}</p>`] : []),
    ...v.others.map(opportunityHtml),
  ];
  if (v.propertyConstraints.length > 0) {
    parts.push(`<h3>${esc(H.constraints)}</h3>`, '<ul style="list-style: none; padding-left: 0;">');
    for (const f of v.propertyConstraints) parts.push(`<li style="border-left: 4px solid #d97706; background: #fffbeb; padding: 6px 8px; margin-bottom: 6px;">${esc(f.text)}${f.citation ? ` <small>(${esc(f.citation)})</small>` : ""}</li>`);
    parts.push("</ul>");
  }
  parts.push(`<h3>${esc(H.verification)}</h3>`, "<ol>" + v.verificationItems.map((i) => `<li>${esc(i)}</li>`).join("") + "</ol>", `<h3>${esc(H.limitations)}</h3>`, "<ul>" + v.coverageLimitations.map((i) => `<li>${esc(i)}</li>`).join("") + "</ul>");
  return parts.join("\n  ");
}
