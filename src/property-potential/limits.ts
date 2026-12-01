/**
 * The limits an opportunity is governed by, read from the ACTIVE rule rows that apply at the property (zoning/resolve.ts has already kept only the unambiguous
 * ones). Only the limits a customer deciding whether to investigate would want are read, and only what the spec states: a row whose spec lacks a field simply
 * contributes nothing, never a guess. Reading is defensive (a rule row is data authored over time): an unexpected shape yields no row, never an error.
 */

import type { RegulatoryRule } from "../regulatory-rule-governance/types.js";
import type { LimitRow, OpportunityType } from "./types.js";

type Spec = Record<string, unknown>;

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Spec | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Spec) : undefined);
const ft = (n: number): string => `${Number.isInteger(n) ? n : n.toFixed(1)} ft`;
const sf = (n: number): string => Math.round(n).toLocaleString("en-US");

function ruleTypeOf(rule: RegulatoryRule): string {
  return (rule.ruleSpecification as { ruleType?: string }).ruleType ?? "";
}
function cite(rule: RegulatoryRule, spec: Spec): string | undefined {
  const own = typeof spec["citation"] === "string" ? (spec["citation"] as string) : undefined;
  return own ?? (rule.citation.smcSections.length > 0 ? `SMC ${rule.citation.smcSections.join(", ")}` : undefined);
}

interface Row {
  label: string;
  value: string;
  placementDependent: boolean;
  citation?: string;
}

/** One reader per rule type: returns the rows that rule contributes. */
const READERS: Record<string, (spec: Spec, rule: RegulatoryRule) => Row[]> = {
  // ---- accessory dwelling units ------------------------------------------------------------------------------------------------------------------------
  ADU_A1_COUNT_AND_DENSITY: (s) => {
    const max = num(s["maxAdusPerLot"]);
    return max === undefined ? [] : [{ label: "Number of ADUs", value: `Up to ${max} per lot`, placementDependent: false, citation: "SMC 23.42.022.C" }];
  },
  ADU_MF_COUNT: (s) => {
    const max = num(s["maxAdusPerLot"]);
    return max === undefined ? [] : [{ label: "Number of ADUs", value: `Up to ${max} per lot; no limit on dwelling units by lot area (floor area ratio governs)`, placementDependent: false, citation: "SMC 23.42.022.C" }];
  },
  ADU_A2_SIZE_LIMIT: (s) => {
    const small = num(s["maxSqFtUpToTwoBedrooms"]);
    const large = num(s["maxSqFtThreePlusBedrooms"]);
    const ext = num(s["conditionalExtendedCapSqFt"]);
    if (small === undefined) return [];
    const parts = [`${sf(small)} sq ft up to two bedrooms`, ...(large !== undefined ? [`${sf(large)} sq ft with three or more`] : []), ...(ext !== undefined ? [`up to ${sf(ext)} sq ft where conditions Permit Preflight cannot establish are met`] : [])];
    return [{ label: "Maximum ADU size", value: parts.join("; "), placementDependent: false, citation: "SMC 23.42.022.G" }];
  },
  ADU_A3_SETBACKS: (s, r) => {
    const front = num(s["frontFt"]);
    const rear = num(s["rearFt"]);
    const side = num(s["sideMinFt"]);
    const parts = [...(front !== undefined ? [`front ${ft(front)}`] : []), ...(rear !== undefined ? [`rear ${ft(rear)}`] : []), ...(side !== undefined ? [`side ${ft(side)} minimum`] : [])];
    return parts.length === 0 ? [] : [{ label: "ADU setbacks", value: parts.join(", "), placementDependent: true, citation: cite(r, s) }];
  },
  ADU_COMM_SETBACKS: (s, r) => [
    { label: "ADU setbacks", value: "None required, except where a residential zone abuts the lot (then the zone's setbacks apply)", placementDependent: true, citation: cite(r, s) },
  ],
  ADU_A4_SEPARATION: (s, r) => {
    const min = num(s["minFt"]);
    if (typeof s["noRequirementText"] === "string") return [{ label: "ADU separation from the house", value: "No separation requirement in this zone", placementDependent: true, citation: cite(r, s) }];
    return min === undefined ? [] : [{ label: "ADU separation from the house", value: `At least ${ft(min)} between structures`, placementDependent: true, citation: cite(r, s) }];
  },
  ADU_A5_HEIGHT: (s, r) => {
    const max = num(s["maxFt"]);
    const tree = num(s["treeRetentionMaxFt"]);
    const roof = num(s["pitchedRoofRidgeAllowanceFt"]);
    if (max === undefined) return [];
    const extra = [...(tree !== undefined && tree !== max ? [`up to ${ft(tree)} where the conditions for the higher limit are met`] : []), ...(roof ? [`a pitched roof may add ${ft(roof)}`] : [])];
    return [{ label: "ADU height limit", value: `${ft(max)}${extra.length > 0 ? `; ${extra.join("; ")}` : ""}`, placementDependent: false, citation: cite(r, s) }];
  },
  ADU_COMM_HEIGHT: (s, r) => {
    const safe = num(s["safeMaxFt"]);
    return [{ label: "ADU height limit", value: `The zone's mapped height limit${safe !== undefined ? ` (at least ${ft(safe)})` : ""}`, placementDependent: false, citation: cite(r, s) }];
  },
  ADU_A6_LOT_COVERAGE: (s) => {
    const p = num(s["maxPercent"]);
    return p === undefined ? [] : [{ label: "Lot coverage limit (with an ADU)", value: `${p}% of the lot`, placementDependent: false, citation: "SMC 23.44.010" }];
  },
  ADU_MF_NO_LOT_COVERAGE_LIMIT: () => [{ label: "Lot coverage", value: "No lot-coverage percentage limit; floor area ratio and setbacks govern", placementDependent: false }],
  ADU_MF_FAR: (s) => {
    const far = num(s["far"]);
    return far === undefined ? [] : [{ label: "Floor area ratio", value: `${far}${typeof s["zoneText"] === "string" ? ` (${s["zoneText"]})` : ""}`, placementDependent: false, citation: "SMC 23.45.510" }];
  },
  // ---- sheds and detached garages ------------------------------------------------------------------------------------------------------------------------
  REAR_SETBACK: (s) => {
    const min = num(s["minFt"]);
    const alley = num(s["minFtIfAlleyAdjacent"]);
    return min === undefined ? [] : [{ label: "Rear setback", value: `${ft(min)}${alley !== undefined ? ` (${ft(alley)} on an alley)` : ""}`, placementDependent: true, citation: "SMC 23.44.090" }];
  },
  SIDE_FRONT_SETBACK_STANDARD: (s) => {
    const front = num(s["frontFt"]);
    const side = num(s["sideMinFt"]);
    const avg = num(s["sideAverageFt"]);
    const parts = [...(front !== undefined ? [`front ${ft(front)}`] : []), ...(side !== undefined ? [`side ${ft(side)} minimum${avg !== undefined ? `, ${ft(avg)} average` : ""}`] : [])];
    return parts.length === 0 ? [] : [{ label: "Front and side setbacks", value: parts.join(", "), placementDependent: true, citation: "SMC 23.44.014" }];
  },
  DWELLING_SEPARATION: (s) => {
    const min = num(s["minFt"]);
    return min === undefined ? [] : [{ label: "Separation from the house", value: `At least ${ft(min)}`, placementDependent: true, citation: "SMC 23.44.090" }];
  },
  GARAGE_SEPARATION: (s) => {
    const inSetback = num(s["inSetbackMinFt"]);
    const between = num(s["betweenStructuresMinFt"]);
    const parts = [...(between !== undefined ? [`${ft(between)} between structures`] : []), ...(inSetback !== undefined ? [`${ft(inSetback)} in a required setback`] : [])];
    return parts.length === 0 ? [] : [{ label: "Garage separation from the house", value: parts.join("; "), placementDependent: true }];
  },
  MF_ACC_SETBACKS: (s, r) => {
    const front = obj(s["front"]);
    const frontMin = num(front?.["minFt"]);
    const side = num(s["sideMinFt"]);
    const parts = [...(frontMin !== undefined ? [`front ${ft(frontMin)} minimum`] : []), ...(side !== undefined ? [`side ${ft(side)} minimum`] : [])];
    return parts.length === 0 ? [] : [{ label: "Accessory structure setbacks", value: parts.join(", "), placementDependent: true, citation: typeof s["placementCitation"] === "string" ? (s["placementCitation"] as string) : cite(r, s) }];
  },
  MF_ACC_HEIGHT: (s, r) => {
    const inSetback = num(s["inSetbackMaxFt"]);
    return inSetback === undefined ? [] : [{ label: "Accessory structure height", value: `Up to ${ft(inSetback)} in a required setback`, placementDependent: true, citation: cite(r, s) }];
  },
  MF_ACC_SEPARATION: (s) => {
    const inSetback = num(s["inSetbackMinFt"]);
    const otherwise = num(s["otherwiseMinFt"]);
    const parts = [...(otherwise !== undefined ? [`${ft(otherwise)} between structures`] : []), ...(inSetback !== undefined ? [`${ft(inSetback)} in a required setback`] : [])];
    return parts.length === 0 ? [] : [{ label: "Separation from the house", value: parts.join("; "), placementDependent: true, citation: "SMC 23.45.518, 23.45.519" }];
  },
  MF_FAR: (s) => {
    const far = num(s["far"]);
    return far === undefined ? [] : [{ label: "Floor area ratio", value: `${far}${typeof s["zoneText"] === "string" ? ` (${s["zoneText"]})` : ""}`, placementDependent: false, citation: "SMC 23.45.510" }];
  },
  COMM_ACC_HEIGHT: (s, r) => {
    const safe = num(s["safeMaxFt"]);
    return [{ label: "Accessory structure height", value: `The zone's mapped height limit${safe !== undefined ? ` (at least ${ft(safe)})` : ""}`, placementDependent: false, citation: cite(r, s) }];
  },
  COMM_ACC_SETBACKS: (s, r) => [{ label: "Accessory structure setbacks", value: "None required, except where a residential zone abuts the lot", placementDependent: true, citation: cite(r, s) }],
  COMM_FAR_NOTE: (s, r) => {
    const min = num(s["minFar"]);
    const max = num(s["maxFar"]);
    return min === undefined || max === undefined ? [] : [{ label: "Floor area ratio", value: `${min} to ${max}, depending on the zone's mapped height`, placementDependent: false, citation: cite(r, s) }];
  },
  // ---- decks -------------------------------------------------------------------------------------------------------------------------------------------------
  DECK_D1_SETBACK_HEIGHT_ALLOWANCE: (s) => {
    const inches = num(s["allowedInSetbackMaxIn"]);
    return inches === undefined ? [] : [{ label: "Deck in a required setback", value: `Up to ${inches} in above grade; higher decks must stay out of the setbacks`, placementDependent: true, citation: "SMC 23.44.014" }];
  },
  DECK_D3_PERMIT_EXEMPTION: (s) => {
    const inches = num(s["maxHeightIn"]);
    return inches === undefined ? [] : [{ label: "Building permit", value: `A deck no higher than ${inches} in above grade can be exempt from a building permit (zoning rules still apply)`, placementDependent: false }];
  },
  DECK_MF_NO_LOT_COVERAGE_LIMIT: () => [{ label: "Lot coverage", value: "No lot-coverage percentage limit; floor area ratio governs", placementDependent: false }],
  // ---- fences ------------------------------------------------------------------------------------------------------------------------------------------------
  FENCE_F1_HEIGHT_LIMIT_STANDARD: (s) => {
    const max = num(s["maxFt"]);
    const abs = num(s["absoluteMaxFt"]);
    return max === undefined ? [] : [{ label: "Fence height (side and rear)", value: `${ft(max)}${abs !== undefined ? `, up to ${ft(abs)} with an open top` : ""}`, placementDependent: true }];
  },
  FENCE_F2_HEIGHT_LIMIT_FRONT_STREET_SIDE: (s) => {
    const max = num(s["maxFt"]);
    const abs = num(s["absoluteMaxFt"]);
    return max === undefined ? [] : [{ label: "Fence height (front and street side)", value: `${ft(max)}${abs !== undefined ? `, up to ${ft(abs)} with an open top` : ""}`, placementDependent: true }];
  },
  FENCE_F5_PERMIT_HEIGHT_EXEMPTION: (s) => {
    const max = num(s["maxFt"]);
    return max === undefined ? [] : [{ label: "Building permit", value: `A fence up to ${ft(max)} can be exempt from a building permit (zoning rules still apply)`, placementDependent: false }];
  },
};

/** Which rule types speak for each opportunity, in the order they are shown. */
const TYPES_FOR: Record<OpportunityType, string[]> = {
  adu: ["ADU_A1_COUNT_AND_DENSITY", "ADU_MF_COUNT", "ADU_A2_SIZE_LIMIT", "ADU_A6_LOT_COVERAGE", "ADU_MF_NO_LOT_COVERAGE_LIMIT", "ADU_A7_FLOOR_AREA_RATIO", "ADU_MF_FAR", "ADU_A3_SETBACKS", "ADU_COMM_SETBACKS", "ADU_A4_SEPARATION", "ADU_A5_HEIGHT", "ADU_COMM_HEIGHT"],
  garage: ["SIDE_FRONT_SETBACK_STANDARD", "REAR_SETBACK", "GARAGE_SEPARATION", "MF_ACC_SETBACKS", "MF_ACC_HEIGHT", "MF_ACC_SEPARATION", "MF_FAR", "COMM_ACC_SETBACKS", "COMM_ACC_HEIGHT", "COMM_FAR_NOTE"],
  shed: ["SIDE_FRONT_SETBACK_STANDARD", "REAR_SETBACK", "DWELLING_SEPARATION", "MF_ACC_SETBACKS", "MF_ACC_HEIGHT", "MF_ACC_SEPARATION", "MF_FAR", "COMM_ACC_SETBACKS", "COMM_ACC_HEIGHT", "COMM_FAR_NOTE"],
  deck: ["DECK_D1_SETBACK_HEIGHT_ALLOWANCE", "DECK_D3_PERMIT_EXEMPTION", "DECK_MF_NO_LOT_COVERAGE_LIMIT"],
  fence: ["FENCE_F1_HEIGHT_LIMIT_STANDARD", "FENCE_F2_HEIGHT_LIMIT_FRONT_STREET_SIDE", "FENCE_F5_PERMIT_HEIGHT_EXEMPTION"],
};

export function extractLimits(type: OpportunityType, rules: RegulatoryRule[]): LimitRow[] {
  const out: LimitRow[] = [];
  const seen = new Set<string>();
  for (const ruleType of TYPES_FOR[type]) {
    const reader = READERS[ruleType];
    if (!reader) continue;
    for (const rule of rules.filter((r) => ruleTypeOf(r) === ruleType)) {
      let rows: Row[] = [];
      try {
        rows = reader(rule.ruleSpecification as unknown as Spec, rule);
      } catch {
        rows = []; // an unexpected spec shape contributes nothing
      }
      for (const row of rows) {
        const key = `${row.label}|${row.value}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ ...row, ruleId: rule.id });
      }
    }
  }
  return out;
}

/** Reads one numeric field of the first applicable rule of a type (for the lot-level arithmetic in assess.ts). */
export function specOf(rules: RegulatoryRule[], ruleType: string): { rule: RegulatoryRule; spec: Spec } | undefined {
  const rule = rules.find((r) => ruleTypeOf(r) === ruleType);
  return rule ? { rule, spec: rule.ruleSpecification as unknown as Spec } : undefined;
}
export { num as specNumber, obj as specObject };
