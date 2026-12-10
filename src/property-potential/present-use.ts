/**
 * What the county's recorded use means for the whole-property report. The report answers "what could I add to my home?", so it is sold only for a lot the
 * county records as a home; a condominium, a business, an institution, a vacant lot or a record with no use is not. Pure.
 */

import type { PresentUseFactValue } from "../property-intelligence/king-county-present-use.js";

export type PresentUseKind = "HOME" | "CONDOMINIUM" | "OTHER" | "UNRECORDED";

export interface PresentUse {
  kind: PresentUseKind;
  /** The county's own words, for the report and messages; undefined when the record has none. */
  label?: string;
}

/** Exactly the county descriptions that mean a home on its own lot. "Single Family(C/I Use)" is a house used commercially, so it is not among them. */
const HOME_USES = new Set(["Single Family(Res Use/Zone)", "Single Family(C/I Zone)", "Townhouse Plat", "Duplex", "Triplex", "4-Plex", "Historic Prop(Residence)", "Mobile Home"]);

export function classifyPresentUse(value: PresentUseFactValue): PresentUse {
  // The county pads and varies spacing in its descriptions: compare the words, not the padding.
  const label = value.presentUse?.replace(/\s+/g, " ").trim() || undefined;
  if (value.propertyType === "K" || label?.startsWith("Condominium")) return { kind: "CONDOMINIUM", ...(label ? { label } : {}) };
  if (!label) return { kind: "UNRECORDED" };
  return { kind: HOME_USES.has(label) ? "HOME" : "OTHER", label };
}

/** "Single Family(Res Use/Zone)" reads as "Single family home" to a customer; other uses keep the county's words. */
export function readableUse(label: string): string {
  if (label.startsWith("Single Family(Res") || label === "Single Family(C/I Zone)") return "Single-family home";
  if (label === "Single Family(C/I Use)") return "House in commercial use";
  if (label === "Townhouse Plat") return "Townhouse";
  if (label === "Historic Prop(Residence)") return "Historic residence";
  return label;
}

/** Why the report is not sold for this property; undefined when it is. */
export function presentUseRefusal(use: PresentUse): string | undefined {
  if (use.kind === "HOME") return undefined;
  const why =
    use.kind === "CONDOMINIUM"
      ? "King County records this property as a condominium, where what can be built is decided with the owners' association"
      : use.kind === "UNRECORDED"
        ? "King County records no present use for this property"
        : `King County records this property's present use as "${readableUse(use.label!)}"`;
  return `${why}. The whole-property report is written for lots with a single-family home, townhouse, duplex, triplex or 4-plex, so it is not offered here. Nothing was charged.`;
}
