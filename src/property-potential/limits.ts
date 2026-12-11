/**
 * The limits an opportunity is governed by, read from the ACTIVE rule rows that apply at the property (zoning/resolve.ts has already kept only the unambiguous
 * ones). Two disciplines, both learned from defects found 2026-12-02:
 *   - a citation is ALWAYS the rule row's own (never typed here: hand-typed sections pointed at the wrong chapter in several zones);
 *   - a sentence says everything the row's specification says that changes the answer (an average beside a minimum, the distance outside a setback, the
 *     condition on a permit exemption), and nothing the specification does not carry. A shorter sentence that is more permissive than the rule is a wrong sentence.
 * A row whose spec lacks a needed field contributes nothing, never a guess; an unexpected shape yields no row, never an error.
 */

import type { RegulatoryRule } from "../regulatory-rule-governance/types.js";
import type { LimitRow, OpportunityType } from "./types.js";

type Spec = Record<string, unknown>;

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
const obj = (v: unknown): Spec | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Spec) : undefined);
const ft = (n: number): string => `${Number.isInteger(n) ? n : n.toFixed(1)} ft`;
const sf = (n: number): string => Math.round(n).toLocaleString("en-US");
const sentence = (text: string): string => text.replace(/[.\s]+$/, "");

function ruleTypeOf(rule: RegulatoryRule): string {
  return (rule.ruleSpecification as { ruleType?: string }).ruleType ?? "";
}

/** A floor area ratio in words: a ratio of 1 reads as the lot area, not "1 times the lot". */
export const timesLot = (ratio: number | string): string => (Number(ratio) === 1 ? "Equal to the lot area" : `${ratio} times the lot`);

/** The rule row's own citation: its sections as stored (a bare Municipal Code section number such as "23.44.080" gets "SMC"; residential-code and SDCI sources are left as written). */
export function citationOf(...rules: (RegulatoryRule | undefined)[]): string | undefined {
  const sections = rules.flatMap((r) => r?.citation.smcSections ?? []).map((s) => (/^\d{2}\.\d{2}/.test(s) ? `SMC ${s}` : s));
  const unique = [...new Set(sections)];
  return unique.length > 0 ? unique.join(", ") : undefined;
}

interface Row {
  label: string;
  value: string;
  placementDependent: boolean;
  /** Further rows whose sections the sentence also rests on. */
  alsoCites?: (RegulatoryRule | undefined)[];
}

type Reader = (spec: Spec, rules: RegulatoryRule[]) => Row[];

const row = (label: string, value: string, placementDependent: boolean, alsoCites?: (RegulatoryRule | undefined)[]): Row[] => [{ label, value, placementDependent, ...(alsoCites ? { alsoCites } : {}) }];
const find = (rules: RegulatoryRule[], ruleType: string): RegulatoryRule | undefined => rules.find((r) => ruleTypeOf(r) === ruleType);

/** "7 ft average, 5 ft minimum", or "5 ft" when the rule states one figure. */
function setback(side: string, required: number, minimum: number | undefined, average?: number): string {
  if (average !== undefined && minimum !== undefined && average !== minimum) return `${side} ${ft(average)} average, ${ft(minimum)} minimum`;
  if (minimum !== undefined && minimum !== required) return `${side} ${ft(required)} average, ${ft(minimum)} minimum`;
  return `${side} ${ft(required)}`;
}

const aduSetbacks: Reader = (s) => {
  const front = num(s["frontFt"]);
  const rear = num(s["rearFt"]);
  const sideMin = num(s["sideMinFt"]);
  if (front === undefined || rear === undefined || sideMin === undefined) return [];
  // A Neighborhood Residential row states the side setback as an average with a minimum; without the average the standard is incomplete and is not shown as if it were whole.
  const smallLotMarker = num(s["smallLotAreaSqFt"]);
  if (smallLotMarker !== undefined && smallLotMarker > 1 && num(s["sideAverageFt"]) === undefined) return [];
  const frontMany = num(s["frontThreeOrMoreUnitsFt"]);
  const rearAlley = num(s["rearAlleyFt"]);
  const smallArea = num(s["smallLotAreaSqFt"]);
  const smallSide = num(s["smallLotSideFt"]);
  const parts = [
    `${setback("front", front, num(s["frontMinFt"]))}${frontMany !== undefined && frontMany !== front ? ` (${ft(frontMany)} with three or more dwelling units)` : ""}`,
    `${setback("rear", rear, num(s["rearMinFt"]))}${rearAlley === 0 ? " (none on an alley)" : rearAlley !== undefined ? ` (${ft(rearAlley)} on an alley)` : ""}`,
    // A threshold of 1 sq ft in a row means "no small-lot variation".
    `${setback("side", sideMin, sideMin, num(s["sideAverageFt"]))}${smallArea !== undefined && smallArea > 1 && smallSide !== undefined ? ` (${ft(smallSide)} on a lot under ${sf(smallArea)} sq ft in a frequent transit service area)` : ""}`,
  ];
  const tallest = num(s["tableMaxHeightFt"]);
  return row("ADU setbacks", `${parts.join("; ")}${tallest !== undefined ? ` (for structures up to ${ft(tallest)})` : ""}`, true);
};

const floorAreaRatio: Reader = (s) => {
  const far = num(s["far"]);
  if (far === undefined) return [];
  const condition = str(s["conditionText"]);
  // A row with `floorPhrase` states a MINIMUM figure: the real limit rises with the mapped height.
  if (str(s["floorPhrase"])) return row("Floor area ratio", `Never less than ${far === 1 ? "the lot area" : `${far} times the lot`}; higher where the mapped height limit is higher${condition ? `. ${sentence(condition)}` : ""}`, false);
  const zone = str(s["zoneText"]);
  const stacked = num(s["farStacked"]);
  return row("Floor area ratio", `${timesLot(far)}${zone ? ` (${zone})` : ""}${stacked !== undefined ? `; ${stacked} for stacked dwelling units` : ""}${condition ? `. ${sentence(condition)}` : ""}`, false);
};

const noLotCoverageLimit: Reader = (s) => {
  const statement = str(s["statement"]);
  return statement ? row("Lot coverage", sentence(statement), false) : [];
};

const fenceHeight =
  (label: string): Reader =>
  (s) => {
    const max = num(s["maxFt"]);
    if (max === undefined) return [];
    const feature = num(s["openFeatureAllowanceFt"]) ?? 0;
    const absolute = num(s["absoluteMaxFt"]);
    return row(label, `${ft(max)}${feature > 0 ? `; up to ${ft(max + feature)} with a predominantly open feature on top` : ""}${absolute !== undefined ? `; the tallest part, including on a slope, may not exceed ${ft(absolute)}` : ""}`, true);
  };

/** An exemption stated without its conditions would be broader than the rule: with a condition row missing, nothing is said (and the standard is reported unreadable). */
const deckPermit = (inches: number, eca: RegulatoryRule | undefined, zoningStill: RegulatoryRule | undefined): Row[] =>
  !eca || !zoningStill
    ? []
    : row("Building permit", `A deck no higher than ${inches} in above grade, not over a basement or story below, can be exempt from a building permit. A deck in an environmentally critical area may need a permit even where it would otherwise be exempt; whether this property has such an area is not established here. Zoning rules still apply`, false, [eca, zoningStill]);

/** One reader per rule type: returns the rows that rule contributes. */
const READERS: Record<string, Reader> = {
  // ---- accessory dwelling units ------------------------------------------------------------------------------------------------------------------------
  ADU_A1_COUNT_AND_DENSITY: (s) => {
    const max = num(s["maxAdusPerLot"]);
    return max === undefined ? [] : row("Number of ADUs", `Up to ${max} per lot; all dwelling units, counting ADUs, are also limited by lot area`, false);
  },
  ADU_MF_COUNT: (s) => {
    const max = num(s["maxAdusPerLot"]);
    const density = str(s["noDensityLimitText"]);
    return max === undefined ? [] : row("Number of ADUs", `Up to ${max} per lot${density ? `. ${sentence(density)}` : ""}`, false);
  },
  ADU_A2_SIZE_LIMIT: (s, rules) => {
    const small = num(s["maxSqFtUpToTwoBedrooms"]);
    const large = num(s["maxSqFtThreePlusBedrooms"]);
    const extendedText = str(s["conditionalExtendedCapText"]);
    const bike = num(s["bikeParkingExclusionSqFt"]);
    if (small === undefined) return [];
    // The relief for an ADU inside or attached to the house is its own row's: said only where that row applies, and not decided here.
    const attached = find(rules, "ADU_A12_ATTACHED_TO_OR_INSIDE_HOUSE");
    const garage = num((attached?.ruleSpecification as unknown as Spec | undefined)?.["attachedGarageExclusionSqFt"]);
    const parts = [
      `${sf(small)} sq ft up to two bedrooms`,
      ...(large !== undefined ? [`${sf(large)} sq ft with three or more`] : []),
      ...(extendedText ? [sentence(extendedText)] : []),
      ...(bike !== undefined ? [`up to ${sf(bike)} sq ft of long-term bicycle parking is not counted`] : []),
      ...(attached ? [`for an ADU inside or attached to the house, a part of the house that existed before July 23, 2023 is not held to the limit${garage !== undefined ? ` and up to ${sf(garage)} sq ft of an attached garage is not counted`  : ""} (whether that applies is not checked)`] : []),
    ];
    return row("Maximum ADU size", parts.join("; "), false, [attached]);
  },
  ADU_A11_CONVERSION_OF_EXISTING_ACCESSORY_STRUCTURE: (s) => {
    const before = str(s["existingBeforeDate"]);
    const first = str(s["housingCodeFirstSection"]);
    const last = str(s["housingCodeLastSection"]);
    if (before === undefined || s["waivesSetbacksAndLotCoverage"] !== true) return [];
    const date = new Date(`${before}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
    return row(
      "Converting an existing accessory structure",
      `A structure that existed before ${date} may be converted to a detached ADU notwithstanding the lot-coverage, yard and setback provisions${s["directorMayWaiveAndModify"] === true ? ", and the Director may waive or modify other provisions" : ""}${first && last ? `; the converted building must meet the minimum housing standards (${first} through ${last})` : ""}. Whether a given building qualifies is not checked`,
      false
    );
  },
  ADU_A3_SETBACKS: aduSetbacks,
  ADU_COMM_SETBACKS: () => row("ADU setbacks", "None required, except where a residential zone abuts the lot or is across an alley from it", true),
  ADU_A4_SEPARATION: (s) => {
    const none = str(s["noRequirementText"]);
    if (none) return row("ADU separation from other structures", sentence(none), true);
    const min = num(s["minFt"]);
    return min === undefined ? [] : row("ADU separation from other structures", `At least ${ft(min)} between structures containing floor area`, true);
  },
  ADU_A5_HEIGHT: (s) => {
    const max = num(s["maxFt"]);
    if (max === undefined) return [];
    const base = str(s["higherLimitText"]) ?? ft(max);
    const tree = num(s["treeRetentionMaxFt"]);
    const ridge = num(s["pitchedRoofRidgeAllowanceFt"]);
    const roofText = str(s["pitchedRoofText"]);
    const extra = [
      ...(!str(s["higherLimitText"]) && tree !== undefined && tree !== max ? [`up to ${ft(tree)} where the conditions for the higher limit are met`] : []),
      // A row's own roof sentence wins: in some zones the allowance is for rooftop features, not a pitched roof.
      ...(roofText ? [sentence(roofText)] : ridge ? [`a pitched roof ridge may rise ${ft(ridge)} above the limit where the code's pitch conditions are met`] : []),
    ];
    return row("ADU height limit", [sentence(base), ...extra].join("; "), false);
  },
  ADU_COMM_HEIGHT: (s) => {
    const safe = num(s["safeMaxFt"]);
    return row("ADU height limit", `The zone's mapped height limit${safe !== undefined ? ` (the lowest mapped limit is ${ft(safe)})` : ""}`, false);
  },
  ADU_A6_LOT_COVERAGE: (s) => {
    const p = num(s["maxPercent"]);
    return p === undefined ? [] : row("Lot coverage limit (all structures)", `Generally ${p}% of the lot; a higher figure applies only to certain developments, and critical-area land can reduce the lot area counted`, false);
  },
  ADU_MF_NO_LOT_COVERAGE_LIMIT: noLotCoverageLimit,
  ADU_MF_FAR: floorAreaRatio,
  // ---- sheds and detached garages ------------------------------------------------------------------------------------------------------------------------
  REAR_SETBACK: (s) => {
    const min = num(s["minFt"]);
    const alley = num(s["minFtIfAlleyAdjacent"]);
    return min === undefined ? [] : row("Rear setback", `${ft(min)}${alley === 0 ? " (none on an alley)" : alley !== undefined ? ` (${ft(alley)} on an alley)` : ""}`, true);
  },
  SIDE_FRONT_SETBACK_STANDARD: (s) => {
    const front = num(s["frontFt"]);
    const reduced = num(s["frontReducedFt"]);
    const sideMin = num(s["sideMinFt"]);
    if (front === undefined || sideMin === undefined) return [];
    const note = str(s["exceptionNote"]);
    return row("Front and side setbacks", `${setback("front", front, undefined)}${reduced !== undefined && reduced !== front ? ` (${ft(reduced)} on some lots)` : ""}; ${setback("side", sideMin, sideMin, num(s["sideAverageFt"]))}${note ? `. ${sentence(note)}` : ""}`, true);
  },
  DWELLING_SEPARATION: (s) => {
    const min = num(s["minFt"]);
    const elsewhere = num(s["outsideRearSetbackFt"]);
    return min === undefined || elsewhere === undefined ? [] : row("Separation from the house", `${ft(min)} (eave to eave) for a shed in the rear setback; ${ft(elsewhere)} between structures containing floor area elsewhere`, true);
  },
  GARAGE_SEPARATION: (s) => {
    const inSetback = num(s["inSetbackMinFt"]);
    const between = num(s["betweenStructuresMinFt"]);
    // The Neighborhood Residential row (it carries an eave figure) gives the 3 ft case for the rear setback only; elsewhere it is not extended to a side setback.
    const rearOnly = (str(s["zoneNoun"]) ?? "").includes("Neighborhood Residential");
    const parts = [...(between !== undefined ? [`${ft(between)} between structures containing floor area`] : []), ...(inSetback !== undefined ? [`${ft(inSetback)} ${rearOnly ? "(eave to eave) for a garage in the rear setback only" : "for a garage standing in a required setback"}`] : [])];
    return parts.length === 0 ? [] : row("Garage separation from the house", parts.join("; "), true);
  },
  MF_ACC_SETBACKS: (s) => {
    const front = obj(s["front"]);
    const frontMin = num(front?.["minFt"]);
    const frontAverage = num(front?.["averageFt"]);
    const street = num(s["streetLotLineMinFt"]);
    const sideMin = num(s["sideMinFt"]);
    const depth = num(s["sideBeyondRearDepthFt"]);
    if (frontMin === undefined || frontAverage === undefined || street === undefined || sideMin === undefined || depth === undefined) return [];
    return row(
      "Accessory structure setbacks",
      `Not in the front setback (${ft(frontAverage)} average, ${ft(frontMin)} minimum); at least ${ft(street)} from a street lot line. It may stand in a rear or side setback only within limits: for example, any part more than ${ft(depth)} from the rear lot line must keep ${ft(sideMin)} from the side lot line`,
      true
    );
  },
  MF_ACC_HEIGHT: (s) => {
    const inSetback = num(s["inSetbackMaxFt"]);
    const elsewhere = str(s["structureHeightText"]);
    return inSetback === undefined ? [] : row("Accessory structure height", `Up to ${ft(inSetback)} in a required setback or separation${elsewhere ? `. Elsewhere: ${sentence(elsewhere)}` : ""}`, true);
  },
  MF_ACC_SEPARATION: (s) => {
    const inSetback = num(s["inSetbackMinFt"]);
    const otherwise = num(s["otherwiseMinFt"]);
    const parts = [...(otherwise !== undefined ? [`${ft(otherwise)} between structures containing floor area`] : []), ...(inSetback !== undefined ? [`${ft(inSetback)} for a structure standing in a required setback`] : [])];
    return parts.length === 0 ? [] : row("Separation from the house", parts.join("; "), true);
  },
  MF_FAR: floorAreaRatio,
  COMM_ACC_HEIGHT: (s) => {
    const safe = num(s["safeMaxFt"]);
    return row("Accessory structure height", `The zone's mapped height limit${safe !== undefined ? ` (the lowest mapped limit is ${ft(safe)})` : ""}`, false);
  },
  COMM_ACC_SETBACKS: () => row("Accessory structure setbacks", "None required at ground level, except where a residential zone abuts the lot or is across an alley from it", true),
  COMM_FAR_NOTE: (s) => {
    const min = num(s["minFar"]);
    const max = num(s["maxFar"]);
    return min === undefined || max === undefined ? [] : row("Floor area ratio", `${min} to ${max} times the lot, depending on the zone's mapped height`, false);
  },
  // ---- decks -------------------------------------------------------------------------------------------------------------------------------------------------
  DECK_D1_SETBACK_HEIGHT_ALLOWANCE: (s) => {
    const inches = num(s["allowedInSetbackMaxIn"]);
    if (inches === undefined) return [];
    const further = str(s["furtherAllowancesText"]);
    const rear = obj(s["rearSetbackAllowance"]);
    const rearHeight = num(rear?.["maxHeightFt"]);
    const rearDistance = num(rear?.["minDistanceFromRearLotLineFt"]);
    const rearSeparation = num(rear?.["minSeparationFromDwellingFt"]);
    const higher = further
      ? sentence(further)
      : rearHeight !== undefined && rearDistance !== undefined && rearSeparation !== undefined
        ? `A higher deck has only limited allowances: for example, certain unenclosed structures up to ${ft(rearHeight)} in the rear setback, at least ${ft(rearDistance)} from the rear lot line and ${ft(rearSeparation)} from the house`
        : undefined;
    // Where the row's own text states the allowance with its conditions (the commercial zones name the 18 inches there), that is the whole answer: a blanket "up to 18 in is allowed" would drop them.
    if (further && new RegExp(`\\b${inches} inches\\b`).test(further)) return row("Deck in a required setback", `${sentence(further)}. SDCI decides whether an allowance applies`, true);
    return higher === undefined ? [] : row("Deck in a required setback", `Up to ${inches} in above grade is allowed. ${higher}. SDCI decides whether a further allowance applies`, true);
  },
  DECK_D2_LOT_COVERAGE_THRESHOLD: (s) => {
    const inches = num(s["notCountedMaxHeightIn"]);
    return inches === undefined ? [] : row("Deck and lot coverage", `A deck, or the part of a deck, no more than ${inches} in above existing grade is not counted toward lot coverage; a higher deck or part of one is`, false);
  },
  DECK_D3_PERMIT_EXEMPTION: (s, rules) => {
    const inches = num(s["maxHeightIn"]);
    return inches === undefined
      ? []
      : deckPermit(inches, find(rules, "DECK_D5_ECA_CONDITION"), find(rules, "DECK_D6_EXEMPTION_NOT_ZONING_COMPLIANCE"));
  },
  DECK_MF_NO_LOT_COVERAGE_LIMIT: noLotCoverageLimit,
  // ---- fences ------------------------------------------------------------------------------------------------------------------------------------------------
  FENCE_F1_HEIGHT_LIMIT_STANDARD: fenceHeight("Fence height (side and rear setbacks)"),
  FENCE_F2_HEIGHT_LIMIT_FRONT_STREET_SIDE: fenceHeight("Fence height (front and street-side setbacks)"),
  FENCE_F5_PERMIT_HEIGHT_EXEMPTION: (s, rules) => {
    const max = num(s["maxFt"]);
    const masonryRule = find(rules, "FENCE_F6_PERMIT_MASONRY_CONCRETE");
    const masonry = num((masonryRule?.ruleSpecification as unknown as Spec | undefined)?.["elementsAboveFt"]);
    // Without the masonry condition the sentence would be broader than the exemption: then say nothing.
    const flood = find(rules, "FENCE_F8_PERMIT_FLOOD_PRONE_CONDITION");
    const zoningStill = find(rules, "FENCE_F7_EXEMPTION_NOT_ZONING_COMPLIANCE");
    if (max === undefined || masonry === undefined || !flood || !zoningStill) return [];
    return row("Building permit", `A fence up to ${ft(max)} with no masonry or concrete element above ${ft(masonry)} can be exempt from a building permit. A flood-prone area can require one, and other conditions can too. Zoning rules still apply`, false, [masonryRule, flood, zoningStill]);
  },
};

/** Which rule types speak for each opportunity, in the order they are shown. */
const TYPES_FOR: Record<OpportunityType, string[]> = {
  adu: ["ADU_A1_COUNT_AND_DENSITY", "ADU_MF_COUNT", "ADU_A2_SIZE_LIMIT", "ADU_A11_CONVERSION_OF_EXISTING_ACCESSORY_STRUCTURE", "ADU_A6_LOT_COVERAGE", "ADU_MF_NO_LOT_COVERAGE_LIMIT", "ADU_MF_FAR", "ADU_A3_SETBACKS", "ADU_COMM_SETBACKS", "ADU_A4_SEPARATION", "ADU_A5_HEIGHT", "ADU_COMM_HEIGHT"],
  garage: ["SIDE_FRONT_SETBACK_STANDARD", "REAR_SETBACK", "GARAGE_SEPARATION", "MF_ACC_SETBACKS", "MF_ACC_HEIGHT", "MF_ACC_SEPARATION", "MF_FAR", "COMM_ACC_SETBACKS", "COMM_ACC_HEIGHT", "COMM_FAR_NOTE"],
  shed: ["SIDE_FRONT_SETBACK_STANDARD", "REAR_SETBACK", "DWELLING_SEPARATION", "MF_ACC_SETBACKS", "MF_ACC_HEIGHT", "MF_ACC_SEPARATION", "MF_FAR", "COMM_ACC_SETBACKS", "COMM_ACC_HEIGHT", "COMM_FAR_NOTE"],
  deck: ["DECK_D1_SETBACK_HEIGHT_ALLOWANCE", "DECK_D2_LOT_COVERAGE_THRESHOLD", "DECK_D3_PERMIT_EXEMPTION", "DECK_MF_NO_LOT_COVERAGE_LIMIT"],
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
        rows = reader(rule.ruleSpecification as unknown as Spec, rules);
      } catch {
        rows = []; // an unexpected spec shape contributes nothing
      }
      for (const { alsoCites, ...r } of rows) {
        const key = `${r.label}|${r.value}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const citation = citationOf(rule, ...(alsoCites ?? []));
        const alsoRuleIds = (alsoCites ?? []).flatMap((a) => (a ? [a.id] : []));
        out.push({ ...r, ...(citation ? { citation } : {}), ruleId: rule.id, ...(alsoRuleIds.length > 0 ? { alsoRuleIds } : {}) });
      }
    }
  }
  return out;
}

/** Applicable standards that could not be turned into a sentence (an unexpected specification): the report must not read as complete without them. */
export function unreadableStandards(type: OpportunityType, rules: RegulatoryRule[]): string[] {
  return rules
    .filter((r) => TYPES_FOR[type].includes(ruleTypeOf(r)))
    .filter((r) => {
      try {
        return READERS[ruleTypeOf(r)]!(r.ruleSpecification as unknown as Spec, rules).length === 0;
      } catch {
        return true;
      }
    })
    .map((r) => r.subject);
}

/** The first applicable rule of a type (for the lot-level arithmetic in assess.ts). */
export function specOf(rules: RegulatoryRule[], ruleType: string): { rule: RegulatoryRule; spec: Spec } | undefined {
  const rule = find(rules, ruleType);
  return rule ? { rule, spec: rule.ruleSpecification as unknown as Spec } : undefined;
}
export { num as specNumber, obj as specObject, str as specString };
