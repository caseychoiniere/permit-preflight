/**
 * What the property report shows, as plain data: one view model feeds the web report (app/components/PropertyPotentialView.tsx) and the PDF
 * (src/report-pdf-rendering/property-potential-html.ts), so the two cannot drift. Pure. Every sentence here is composed from the stored result's own facts and
 * statuses; nothing is added that the assessment did not establish.
 */

import { POTENTIAL_STATUS_LABEL, PotentialStatus } from "./types.js";
import type { Opportunity, OpportunityType, PropertyPotentialResult } from "./types.js";

export type StatusTone = "success" | "info" | "warning" | "danger" | "neutral";

const TONE: Record<PotentialStatus, StatusTone> = {
  STRONG_CANDIDATE: "success",
  POSSIBLE_WITH_CONSTRAINTS: "info",
  REQUIRES_VERIFICATION: "warning",
  MAJOR_CONSTRAINT_IDENTIFIED: "danger",
  NOT_APPLICABLE: "neutral",
  NOT_YET_SUPPORTED: "neutral",
};

export interface FactView {
  text: string;
  citation?: string;
}
export interface FactGroupView {
  kind: "favorable" | "constraints" | "unresolved";
  heading: string;
  items: FactView[];
}
export interface OpportunityView {
  type: OpportunityType;
  title: string;
  status: PotentialStatus;
  statusLabel: string;
  tone: StatusTone;
  summary: string;
  groups: FactGroupView[];
  limits: { label: string; value: string; citation?: string; placementDependent: boolean }[];
  drillDown: { available: boolean; label: string; href?: string; unavailableReason?: string };
}
export interface PropertyPotentialView {
  title: string;
  /** The three questions a customer comes with, answered from the result. */
  headline: { label: string; text?: string; items?: string[] }[];
  overview: { label: string; value: string }[];
  /** ADU, shown first and prominently. */
  lead: OpportunityView | undefined;
  others: OpportunityView[];
  propertyConstraints: FactView[];
  verificationItems: string[];
  coverageLimitations: string[];
}

export const PROPERTY_POTENTIAL_HEADINGS = {
  title: "Property development potential",
  overview: "Property overview",
  opportunities: "Development opportunities",
  otherOpportunities: "Other projects",
  constraints: "Property constraints",
  verification: "What to investigate before spending money",
  limitations: "What this report does not cover",
  placementNote: "* Depends on exactly where the structure would stand; shown as a limit, not judged.",
  rules: "Rules that apply here",
} as const;

const GROUP_HEADING = { favorable: "Looks favorable", constraints: "Constraints", unresolved: "Still unresolved" } as const;

const sf = (n: number): string => Math.round(n).toLocaleString("en-US");
const SHORT_NAME: Record<OpportunityType, string> = { adu: "ADU", garage: "detached garage", shed: "shed or accessory structure", deck: "deck", fence: "fence" };
export const DRILL_DOWN_LABEL: Record<OpportunityType, string> = {
  adu: "Screen a specific ADU design on this property",
  garage: "Screen a specific detached garage on this property",
  shed: "Screen a specific shed on this property",
  deck: "Screen a specific deck on this property",
  fence: "Screen a specific fence on this property",
};

export function opportunityView(o: Opportunity, parcelId: string): OpportunityView {
  const groups: FactGroupView[] = [
    { kind: "favorable" as const, heading: GROUP_HEADING.favorable, items: o.favorable },
    { kind: "constraints" as const, heading: GROUP_HEADING.constraints, items: o.constraints },
    { kind: "unresolved" as const, heading: GROUP_HEADING.unresolved, items: o.unresolved },
  ]
    .filter((g) => g.items.length > 0)
    .map((g) => ({ ...g, items: g.items.map((f) => ({ text: f.text, ...(f.citation ? { citation: f.citation } : {}) })) }));
  return {
    type: o.type,
    title: o.title,
    status: o.status,
    statusLabel: POTENTIAL_STATUS_LABEL[o.status],
    tone: TONE[o.status],
    summary: o.summary,
    groups,
    limits: o.limits.map((l) => ({ label: l.label, value: l.value, ...(l.citation ? { citation: l.citation } : {}), placementDependent: l.placementDependent })),
    drillDown: {
      available: o.drillDown.available,
      label: DRILL_DOWN_LABEL[o.type],
      ...(o.drillDown.available ? { href: `/configure?parcel=${encodeURIComponent(parcelId)}&type=${o.type}` } : {}),
      ...(o.drillDown.unavailableReason ? { unavailableReason: o.drillDown.unavailableReason } : {}),
    },
  };
}

function joinTitles(titles: string[]): string {
  return titles.length <= 1 ? titles.join("") : `${titles.slice(0, -1).join(", ")} and ${titles[titles.length - 1]}`;
}

export function buildPropertyPotentialView(result: PropertyPotentialResult): PropertyPotentialView {
  const opportunities = result.opportunities.map((o) => opportunityView(o, result.parcelId));
  const major = result.opportunities.filter((o) => o.status === PotentialStatus.MAJOR_CONSTRAINT_IDENTIFIED);
  const unresolved = result.opportunities.filter((o) => o.status === PotentialStatus.REQUIRES_VERIFICATION);
  const notCovered = result.opportunities.filter((o) => o.status === PotentialStatus.NOT_YET_SUPPORTED);
  const nothingAssessed = result.opportunities.every((o) => o.status === PotentialStatus.NOT_YET_SUPPORTED || o.status === PotentialStatus.NOT_APPLICABLE);

  // Grouped by status, so five identical badges read as one sentence, not five.
  const strong = result.opportunities.filter((o) => o.status === PotentialStatus.STRONG_CANDIDATE);
  const possible = result.opportunities.filter((o) => o.status === PotentialStatus.POSSIBLE_WITH_CONSTRAINTS);
  const promisingText = `No lot-level obstacle found for: ${joinTitles(strong.map((o) => SHORT_NAME[o.type]))}. Where each would go, and whether it fits there, was not checked.`;
  const o = result.overview;
  const undetermined = o.undeterminedHazards;
  const criticalAreas = !o.mappedConstraintsChecked
    ? "Could not be retrieved for this report (confirm with SDCI)"
    : undetermined
      ? o.mappedConstraints.length > 0
        ? `${o.mappedConstraints.length} mapped; ${undetermined.names.length} could not be determined (see Property constraints)`
        : undetermined.names.length >= undetermined.of
          ? "Could not be determined for this report (confirm with SDCI)"
          : `None mapped among those that could be determined; could not determine: ${undetermined.names.join(", ")} (confirm with SDCI)`
      : o.mappedConstraints.length > 0
        ? `${o.mappedConstraints.length} mapped (see Property constraints)`
        : "None mapped (the maps are advisory)";
  // An item that only records a failed or inconclusive lookup is not counted as a constraint.
  const actualConstraints = result.propertyConstraints.length - (undetermined?.names.length ?? 0);
  const headline: { label: string; text?: string; items?: string[] }[] = [
    {
      label: "What looks promising",
      text: strong.length > 0 ? promisingText : "Nothing could be assessed as clear of obstacles at the property level yet.",
    },
    {
      label: "What looks difficult",
      text: nothingAssessed
        ? "None of these projects could be assessed for this property's zoning, so nothing here says whether there is an obstacle."
        : major.length > 0 || (result.difficulties?.length ?? 0) > 0 || possible.length > 0
          ? [...major.map((o) => o.summary), ...(result.difficulties ?? []), ...(possible.length > 0 ? [`Constraints found for: ${joinTitles(possible.map((o) => SHORT_NAME[o.type]))} (see each project below).`] : [])].join(" ")
          : unresolved.length === result.opportunities.length
            ? "Not enough could be established at the property level to say whether there is an obstacle: every project below needs verification."
            : actualConstraints > 0
            ? `No major obstacle was found, but ${actualConstraints === 1 ? "one property-wide constraint" : `${actualConstraints} property-wide constraints`} should be understood first (see Property constraints).`
            : unresolved.length === result.opportunities.length
              ? "Not enough could be established at the property level to say whether there is an obstacle: every project below needs verification."
            : unresolved.length > 0 || notCovered.length > 0
              ? "No major obstacle was found among what could be checked; some opportunities still need verification or are not yet covered."
              : "No major property-level obstacle was found.",
    },
    {
      label: "What to investigate first",
      ...(result.verificationItems.length > 0
        ? { items: result.verificationItems.slice(0, 3) }
        : { text: unresolved.length > 0 ? "See what needs verification below." : "Nothing beyond choosing a specific design to screen." }),
    },
  ];

  const overview: { label: string; value: string }[] = [
    {
      label: "Zoning",
      value:
        o.zoning.designations.length > 0
          ? `${o.zoning.designations.map((d) => `${d.label} (${d.familyName}${o.zoning.designations.length > 1 ? `, ${Math.round(d.share * 100)}% of the lot` : ""})`).join("; ")}${o.zoning.note ? `; ${o.zoning.note}` : ""}`
          : o.zoning.note ?? "Not available",
    },
    { label: "Lot area", value: o.lotAreaSqFt !== undefined ? `${sf(o.lotAreaSqFt)} sq ft` : "Could not be computed" },
    ...(o.presentUse ? [{ label: "Use (King County record)", value: o.presentUse }] : []),
    {
      label: "Existing buildings",
      value: o.existing.available && o.existing.buildingCount === 0
        ? "None mapped (the outlines can miss or lag what is on the ground)"
        : o.existing.available
        ? `${o.existing.buildingCount} mapped, about ${sf(o.existing.mappedFootprintSqFt ?? 0)} sq ft of footprint${o.existing.mappedCoveragePercent !== undefined ? ` (${o.existing.mappedCoveragePercent}% of the lot)` : ""}`
        : o.existing.unavailableReason ?? "Not available",
    },
    { label: "Mapped critical areas", value: criticalAreas },
    ...(o.landmarkChecked === false ? [{ label: "Landmark status", value: "Could not be retrieved for this report (confirm with the City)" }] : []),
    ...(o.overlayNotes.length > 0 ? [{ label: "Overlays and districts", value: o.overlayNotes.join("; ") }] : []),
  ];

  return {
    title: PROPERTY_POTENTIAL_HEADINGS.title,
    headline,
    overview,
    lead: opportunities.find((x) => x.type === "adu"),
    others: opportunities.filter((x) => x.type !== "adu"),
    propertyConstraints: result.propertyConstraints.map((f) => ({ text: f.text, ...(f.citation ? { citation: f.citation } : {}) })),
    verificationItems: result.verificationItems,
    coverageLimitations: result.coverageLimitations,
  };
}

/** Narrows a stored evidence value to a result this view can render (an older or foreign shape renders nothing rather than throwing). */
export function isPropertyPotentialResult(value: unknown): value is PropertyPotentialResult {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<PropertyPotentialResult>;
  return v.version === 1 && typeof v.parcelId === "string" && Array.isArray(v.opportunities) && typeof v.overview === "object" && v.overview !== null && Array.isArray(v.verificationItems);
}
