/**
 * Property Development Potential assessment. Pure: given the property's zoning, parcel facts and the ACTIVE rules each project type already uses, summarize what
 * each supported opportunity looks like at the PROPERTY level. It composes the existing zoning layer (purchase eligibility, rule resolution), the screening
 * engine's own critical-area and lot-coverage arithmetic (including its 50% and 60% lot-coverage figures), and limits read from ACTIVE rule rows; it adds no
 * regulatory threshold of its own, only three judgement margins, named below, that can only make an answer more cautious.
 *
 * What it does not do: answer anything that depends on where a structure would stand. Such limits (setbacks, separation) are listed as limits, flagged as
 * placement-dependent, and never judged. Unknowns are never turned into negative conclusions, and never into favorable ones: "no lot-level obstacle found" (STRONG_CANDIDATE) requires that
 * every fact this assessment relies on was actually established. Mapped building outlines are never treated as proof that a limit is exceeded (the screening
 * reports do not either): they can differ from what the code counts in both directions.
 */

import type { RegulatoryRule } from "../regulatory-rule-governance/types.js";
import { deriveEcaRegulatoryImplication } from "../regulatory-rules-engine/eca-implication.js";
import { evaluateEcaLotAreaAdjustment } from "../regulatory-rules-engine/evaluate.js";
import { computeThresholdTolerance } from "../regulatory-rules-engine/lot-coverage-tolerance.js";
import { FindingClassification } from "../regulatory-rules-engine/types.js";
import { MappedIntersectionResult } from "../spatial-analysis/types.js";
import { EXPECTED_HAZARD_TYPES } from "../spatial-analysis/eca.js";
import type { CriticalAreaFinding } from "../spatial-analysis/types.js";
import { PROJECT_NOUN_PLURAL } from "../zoning/core-claims.js";
import type { CoreProjectType } from "../zoning/core-claims.js";
import { ZONE_FAMILY_INFO, ZoneFamily } from "../zoning/designation.js";
import { evaluatePurchaseEligibility } from "../zoning/eligibility.js";
import { resolveApplicableRules } from "../zoning/resolve.js";
import type { ZoningContext } from "../zoning/context.js";
import { readableUse } from "./present-use.js";
import type { PresentUse } from "./present-use.js";
import { citationOf, extractLimits, specNumber, specObject, specOf, specString, timesLot, unreadableStandards } from "./limits.js";
import { OPPORTUNITY_ORDER, OPPORTUNITY_TITLE, PotentialStatus } from "./types.js";
import type { LimitRow, Opportunity, OpportunityType, PotentialFact, PropertyOverview, PropertyPotentialResult } from "./types.js";

/** What to investigate, most consequential first: 1 the zoning or a fact the property-level answer rests on, 2 limits the lot-level arithmetic cannot settle, 3 settling placement, 4 standing advisories. */
interface Tiered {
  tier: 1 | 2 | 3 | 4;
  text: string;
}

/** Remaining lot-coverage room below this share of the limit is called limited (a judgement margin, not a code figure; it only makes an answer more cautious). */
const LIMITED_HEADROOM_FRACTION = 0.15;
/**
 * Floors above and below ground are not mapped, so the room left under a floor-area limit is never stated. If the mapped footprints ALONE already use this share
 * of a fixed limit, one more floor on the existing buildings could reach it, so the report says floor area may be limited (a judgement margin; below it nothing
 * is concluded either way).
 */
const FAR_FOOTPRINT_CAUTION_FRACTION = 0.5;
/** Mapped building footprints at or above this share of the lot leave little open ground, whatever the zone's coverage rules say (a judgement margin; it only makes an answer more cautious). */
const LITTLE_OPEN_GROUND_FRACTION = 0.75;

export interface ExistingDevelopment {
  buildingCount: number;
  mappedFootprintSqFt: number;
  caveat: string;
}

export interface PropertyPotentialInput {
  parcelId: string;
  zoning: ZoningContext;
  /** Parcel area; undefined when it could not be computed. */
  lotAreaSqFt?: number;
  /** Mapped existing buildings; undefined when the building outlines could not be retrieved. */
  existing?: ExistingDevelopment;
  existingUnavailableReason?: string;
  /** Critical-area results; undefined when the layer could not be retrieved. */
  ecaFindings?: CriticalAreaFinding[];
  /** What the county records the property being used as. */
  presentUse: PresentUse;
  /** Whether the City's landmark lookup answered. When it did not, "no landmark overlay" is unknown, never "not a landmark". */
  landmarkChecked: boolean;
  /** The ACTIVE rules each project type uses. */
  rulesByProject: Record<CoreProjectType, RegulatoryRule[]>;
}

const sf = (n: number): string => Math.round(n).toLocaleString("en-US");
const HAZARD_LABEL: Record<string, string> = {
  steep_slope: "steep slope",
  known_slides: "known slide",
  potential_slide_areas: "potential slide",
  riparian_corridor: "riparian corridor",
  wetland: "wetland",
  priority_habitat: "priority habitat",
  flood_prone: "flood-prone",
  landfill_historical: "historical landfill",
  liquefaction_prone: "liquefaction-prone",
  peat_settlement: "peat settlement-prone",
};
const pretty = (hazard: string): string => HAZARD_LABEL[hazard] ?? hazard.replace(/_/g, " ").toLowerCase();
/** Eligibility messages are written for the purchase gate; "Nothing was charged ..." has no place in a report. */
const stripCharge = (message: string): string => message.replace(/\s*Nothing was charged[^.]*\.?\s*$/i, "").trim();
const wordList = (items: string[]): string => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const andList = (items: string[]): string => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join("; ")}; and ${items[items.length - 1]}`);

// ---- lot-level arithmetic read from rule specs -----------------------------------------------------------------------------------------------------------

interface DensityOutcome {
  /** Dwelling units the lot area allows by the base formula. */
  byFormula: number;
  /** "ALLOWS" two units (a house and one ADU); "CONDITIONAL" only under a small- or mid-lot allowance that needs conditions; "BLOCKS" neither. */
  forHouseAndAdu: "ALLOWS" | "CONDITIONAL" | "BLOCKS";
  note?: string;
}

/** SMC 23.44.060: one dwelling unit per `lotSqFtPerUnit` of lot area (a fraction over the rounding threshold rounds up), with allowances for smaller lots. A spec missing any field it needs is unknown, never "blocked". */
function neighborhoodResidentialDensity(spec: Record<string, unknown>, area: number): DensityOutcome | undefined {
  const per = specNumber(spec["lotSqFtPerUnit"]);
  const roundUp = specNumber(spec["roundUpFractionOver"]);
  const smallMax = specNumber(spec["smallLotMaxSqFt"]);
  const smallUnits = specNumber(spec["smallLotMaxUnits"]);
  const midMax = specNumber(spec["midLotMaxSqFt"]);
  const midUnits = specNumber(spec["midLotMaxUnits"]);
  if (per === undefined || roundUp === undefined || smallMax === undefined || smallUnits === undefined || midMax === undefined || midUnits === undefined) return undefined;
  const exact = area / per;
  const whole = Math.floor(exact);
  const byFormula = whole + (exact - whole > roundUp + 1e-9 ? 1 : 0);
  const smallNote = `a lot under ${sf(smallMax)} sq ft may have up to ${smallUnits} units, which requires that it contain no riparian corridor, wetland or wetland buffer, submerged land or shoreline setback area, or steep-slope area where development is not allowed`;
  const midNote = `a lot under ${sf(midMax)} sq ft may qualify for up to ${midUnits} units under conditions Permit Preflight does not establish`;
  // Allowances that could allow more than the base formula, for a lot of this size: stated beside it, never decided.
  const allowances = [...(area < smallMax && smallUnits > byFormula ? [smallNote] : []), ...(area < midMax && midUnits > byFormula ? [midNote] : [])];
  if (byFormula >= 2) return { byFormula, forHouseAndAdu: "ALLOWS", ...(allowances.length > 0 ? { note: allowances.join("; ") } : {}) };
  if (area < smallMax && smallUnits >= 2) return { byFormula, forHouseAndAdu: "CONDITIONAL", note: smallNote };
  if (area < midMax && midUnits >= 2) return { byFormula, forHouseAndAdu: "CONDITIONAL", note: midNote };
  return { byFormula, forHouseAndAdu: "BLOCKS" };
}

/**
 * Floor area ratio under the Neighborhood Residential bands of the rule row (SMC 23.44.050), for ONE stated scenario: one house and one ADU, two dwelling units
 * in total. The bands rise with the number of units, so with more units the limit is higher (a duplex with an ADU is three); the report says which scenario it states.
 * A band table with any entry unreadable is unknown, never a shorter table.
 */
function neighborhoodResidentialFarSqFt(spec: Record<string, unknown>, area: number): { far: number; byRatioSqFt: number; limitSqFt: number; smallLotFloorSqFt?: number } | undefined {
  const bandsRaw = Array.isArray(spec["bands"]) ? (spec["bands"] as unknown[]) : [];
  const bands = bandsRaw.map((b) => ({ far: specNumber(specObject(b)?.["far"]), over: specNumber(specObject(b)?.["overSqFtPerUnit"]) })).filter((b): b is { far: number; over: number } => b.far !== undefined && b.over !== undefined);
  const denser = specNumber(spec["denserFar"]);
  const smallArea = specNumber(spec["smallLotAreaSqFt"]);
  const smallMin = specNumber(spec["smallLotMinChargeableSqFt"]);
  if (bandsRaw.length === 0 || bands.length !== bandsRaw.length || denser === undefined || smallArea === undefined || smallMin === undefined) return undefined;
  const perUnit = area / 2;
  const band = [...bands].sort((a, b) => b.over - a.over).find((b) => perUnit > b.over);
  const far = band ? band.far : denser;
  const byRatioSqFt = far * area;
  return { far, byRatioSqFt, limitSqFt: area < smallArea ? Math.max(byRatioSqFt, smallMin) : byRatioSqFt, ...(area < smallArea ? { smallLotFloorSqFt: smallMin } : {}) };
}

/** Scale for a floor-area limit: how much of it the mapped footprints alone would use. Floors above and below ground are not mapped, so the room left is never stated. */
function farIsCloseToLimit(mappedFootprintSqFt: number | undefined, limitSqFt: number): boolean {
  return mappedFootprintSqFt !== undefined && limitSqFt > 0 && mappedFootprintSqFt / limitSqFt >= FAR_FOOTPRINT_CAUTION_FRACTION;
}

function farContext(mappedFootprintSqFt: number | undefined, limitSqFt: number): string {
  if (mappedFootprintSqFt === undefined || limitSqFt <= 0) return "The existing chargeable floor area (all floors) is not known, so the room left could not be determined.";
  return `The mapped roof outlines alone are about ${sf(mappedFootprintSqFt)} sq ft (${Math.round((mappedFootprintSqFt / limitSqFt) * 100)}% of the figure above); roof area is not chargeable floor area, and floors above and below ground are not mapped, so the room left could not be determined.`;
}

/** The rule row that establishes the lot-coverage percentage for each project. A deck has none: its row only says which decks count toward coverage. */
const COVERAGE_RULE: Partial<Record<OpportunityType, string>> = { adu: "ADU_A6_LOT_COVERAGE", garage: "LOT_COVERAGE", shed: "SHED_LOT_COVERAGE_C1A_BASE_MAXIMUM" };
/** The rows that establish the higher 60% allowance; only where one applies is that figure stated. */
const HIGHER_COVERAGE_RULES = ["SHED_LOT_COVERAGE_C1C_TRANSIT_BONUS", "SHED_LOT_COVERAGE_C1D_STACKED_BONUS"];

type CoverageBand = "ROOM" | "LIMITED" | "OVER_STANDARD" | "OVER_SPECIAL";

/** Where the mapped existing buildings stand against SMC 23.44.080, using the screening engine's own thresholds. Estimates only: never a definite exceedance. */
function coverageBand(area: number, mappedSqFt: number, percent: 50 | 60): { band: CoverageBand; limitSqFt: number } {
  const limitSqFt = (area * percent) / 100;
  const withinStandard = computeThresholdTolerance(area, mappedSqFt, percent).kind.startsWith("WITHIN");
  if (withinStandard) return { band: limitSqFt - mappedSqFt < LIMITED_HEADROOM_FRACTION * limitSqFt ? "LIMITED" : "ROOM", limitSqFt };
  return { band: computeThresholdTolerance(area, mappedSqFt, 60).kind.startsWith("WITHIN") ? "OVER_STANDARD" : "OVER_SPECIAL", limitSqFt };
}

/** Why a lot-area-based answer is not established when a map shows, or could not rule out for this lot, a critical area of a kind that is left out of the counted lot area. */
const COUNTED_AREA_UNKNOWN = "how much of the lot area counts once critical areas are taken out";

/** No affirmative answer implies room: nothing here fits a structure to the lot, and on some lots with no other obstacle a new detached structure has nowhere to go. */
const FIT_NOT_CHECKED = "Whether it would fit on this lot was not checked: that depends on placement, setbacks and distance from the existing buildings.";

/** A fence is not fitted to ground the way a structure is: what is unchecked is where it would run. */
const FENCE_RUN_NOT_CHECKED = "Where it would run was not checked: the height allowed depends on which lot line it stands along.";

const OUTLINE_CAVEAT = "Aerial roof outlines can differ from what the code counts (eaves, low decks, recent construction or demolition), so confirm with a survey.";

// ---- opportunity assessment -----------------------------------------------------------------------------------------------------------------------------------

interface PropertyWide {
  mapped: PotentialFact[];
  /** The mapped hazards, named, for the sentence that says why every project carries the same constraint. */
  mappedNames: string[];
  indeterminate: PotentialFact[];
  overlayNotes: string[];
  splitZones: boolean;
}

function assessOpportunity(type: OpportunityType, input: PropertyPotentialInput, wide: PropertyWide, drillDownAvailable: boolean, coverageOverElsewhere: boolean): { opportunity: Opportunity; verification: Tiered[]; ruleIds: string[]; hasPlacementLimits?: boolean; coverageOver?: boolean } {
  const rules = input.rulesByProject[type] ?? [];
  const title = OPPORTUNITY_TITLE[type];
  const plural = PROJECT_NOUN_PLURAL[type];
  const base = { type, title, favorable: [] as PotentialFact[], constraints: [] as PotentialFact[], unresolved: [] as PotentialFact[], limits: [] as LimitRow[], drillDown: { projectType: type, available: drillDownAvailable } };
  const finish = (status: PotentialStatus, summary: string, extra: Partial<Opportunity> = {}, verification: Tiered[] = [], ruleIds: string[] = []) => ({ opportunity: { ...base, ...extra, status, summary } as Opportunity, verification, ruleIds });

  const elig = evaluatePurchaseEligibility({ projectType: type, zoning: input.zoning, activeRules: rules, requireAllZones: false });
  if (!elig.eligible) {
    const message = stripCharge(elig.message);
    const unavailableDrill = { ...base.drillDown, available: false, unavailableReason: message };
    if (elig.code === "NOT_APPLICABLE_TO_ZONE") return finish(PotentialStatus.NOT_APPLICABLE, message, { drillDown: unavailableDrill });
    if (elig.code === "ZONE_NOT_YET_SUPPORTED") {
      return finish(PotentialStatus.NOT_YET_SUPPORTED, `${message} That says nothing about whether it is possible here.`, { drillDown: unavailableDrill });
    }
    return finish(PotentialStatus.REQUIRES_VERIFICATION, `${message}`, { drillDown: unavailableDrill }, [{ tier: 1, text: `Zoning must be established for this property before ${plural} can be assessed.` }]);
  }

  const resolution = resolveApplicableRules({ zoning: input.zoning, candidateRules: rules });
  const limits = extractLimits(type, resolution.rules);
  const favorable: PotentialFact[] = [];
  const constraints: PotentialFact[] = [];
  const unresolved: PotentialFact[] = [];
  const verification: Tiered[] = [];
  let definiteObstacle: string | undefined;
  /** Facts this opportunity relies on that were not established: any one of them rules out an affirmative status. */
  const missing: string[] = [];
  let coverageOver = false;
  const area = input.lotAreaSqFt;
  const exclusions = evaluateEcaLotAreaAdjustment(input.ecaFindings ?? []);
  // A map that did not answer leaves the counted lot area just as unsettled as one that shows something.
  const exclusionIndicated = exclusions.status === "REQUIRES_VERIFICATION" && (exclusions.mapIndicatedCategories?.length ?? 0) + (exclusions.unansweredCategories?.length ?? 0) > 0;
  // Maps that were never retrieved leave it just as unknown: no density or coverage-room figure is presented as favorable.
  const countedAreaUnknown = input.ecaFindings === undefined || exclusionIndicated;

  const familyNames = [...new Set(resolution.lotZones.map((z) => ZONE_FAMILY_INFO[z.family].name))];
  const zoneText = `${familyNames.join(" and ")} zoning`;
  const countRule = specOf(resolution.rules, "ADU_A1_COUNT_AND_DENSITY") ?? specOf(resolution.rules, "ADU_MF_COUNT");
  const opening =
    type === "adu"
      ? // Said as the cited rows say it: they set the number allowed per lot (their other sections cover density).
        countRule && specNumber(countRule.spec["maxAdusPerLot"]) !== undefined
        ? { text: `Up to ${specNumber(countRule.spec["maxAdusPerLot"])} ADUs per lot are allowed in this zoning context (${zoneText}), subject to the limits below.`, citation: citationOf(countRule.rule)!, ruleId: countRule.rule.id }
        : { text: `ADUs are handled by the development standards of ${zoneText}; the limits that apply here are listed below.` }
      : undefined;
  if (opening) favorable.push(opening);

  // Where the property is in more than one zone, a standard the zones answer differently is not settled at the property level.
  // Stated once, not once per standard: a split lot would otherwise list a dozen near-identical lines.
  if (resolution.ambiguousClaims.length > 0) {
    const names = [...new Set(resolution.ambiguousClaims.map((c) => c.subject.split(" - ")[0]!.trim()))];
    const shown = names.slice(0, 3).join(", ");
    unresolved.push({ text: `The property is in more than one zone, and ${names.length} standard${names.length === 1 ? " is" : "s are"} answered differently in them (${shown}${names.length > 3 ? ", and others" : ""}). Which applies depends on where you build.` });
    verification.push({ tier: 1, text: "The property is in more than one zone: confirm which zone's standards apply where you would build." });
  }

  if (type === "adu") {
    const density = specOf(resolution.rules, "ADU_A1_COUNT_AND_DENSITY");
    if (density) {
      const d = area !== undefined ? neighborhoodResidentialDensity(density.spec, area) : undefined;
      if (d && area !== undefined) {
        const fact = (text: string): PotentialFact => ({ text, citation: citationOf(density.rule)!, ruleId: density.rule.id });
        if (d.forHouseAndAdu === "ALLOWS") {
          const extra = d.note ? ` Allowances for smaller lots may allow more: ${d.note}.` : "";
          const stated = `The base density formula gives ${d.byFormula} dwelling units in total for this lot's area (${sf(area)} sq ft), counting the existing house and ADUs, if the whole lot counts. How many exist now is not known.${extra}`;
          if (countedAreaUnknown) {
            unresolved.push(fact(`${stated} A critical area that is mapped here, or could not be settled from the map, may include land that is not counted in the lot area, which would lower the base figure.`));
            missing.push(COUNTED_AREA_UNKNOWN);
          } else favorable.push(fact(stated));
          verification.push({ tier: 2, text: "Confirm how many dwelling units the property has now: density counts them together with any ADU." });
        } else if (d.forHouseAndAdu === "CONDITIONAL") {
          unresolved.push(fact(`This lot's area (${sf(area)} sq ft) supports ${d.byFormula} dwelling unit${d.byFormula === 1 ? "" : "s"} by the base density formula; an ADU would make at least two. ${d.note![0]!.toUpperCase()}${d.note!.slice(1)}.${exclusionIndicated ? " A mapped critical-area layer indicates such land may be present." : ""}`));
          missing.push("whether a small-lot or mid-lot unit allowance applies");
          verification.push({ tier: 1, text: "Confirm with SDCI whether a small-lot or mid-lot unit allowance applies: without one, the lot area does not allow a house and an ADU." });
        } else {
          definiteObstacle = `This lot's area (${sf(area)} sq ft) supports ${d.byFormula} dwelling unit${d.byFormula === 1 ? "" : "s"} by the density formula, and an ADU would make at least two (no small-lot allowance covers it).`;
          constraints.push(fact(definiteObstacle));
        }
      } else if (area === undefined) {
        unresolved.push({ text: "The lot area could not be computed, so the dwelling-unit density an ADU must fit within could not be checked.", ruleId: density.rule.id });
        missing.push("the lot area");
      } else {
        missing.push("the dwelling-unit density the lot area allows");
      }
    }
  }

  // These standards are for projects added to a home. The report is only sold for one, so this guards a record that changed between payment and generation.
  const use = input.presentUse;
  if (use.kind !== "HOME" && (type !== "fence" || use.kind === "CONDOMINIUM")) {
    const record = use.kind === "CONDOMINIUM" ? "a condominium, where what can be built is decided with the owners' association" : use.label ? `"${readableUse(use.label)}", not a home` : "no present use";
    unresolved.push({ text: `King County records this property as ${record}.` });
    missing.push(use.kind === "CONDOMINIUM" ? "what the condominium's owners may build" : "whether there is a home on the property");
    verification.push({ tier: 1, text: "Confirm what the property is used for and who can build on it: King County does not record it as a home on its own lot." });
  }

  // Everything but a fence is added to a lot that has a main building: none mapped means that is not established (the lot may be vacant, or the outlines behind).
  if (type !== "fence" && input.existing && input.existing.buildingCount === 0) {
    unresolved.push({ text: `No building is mapped on this property. ${type === "adu" ? "An ADU is added" : `${type === "shed" ? "A shed" : `A ${type}`} is normally added`} to a lot with a main building, and whether there is one could not be established.` });
    missing.push("whether there is a main building on the property");
    verification.push({ tier: 1, text: "Confirm what is on the property: no building is mapped on it, and an ADU, garage, shed or deck is added to a lot with a main building." });
  }
  // Mapped outlines adding up to more than the lot are a measurement that disagrees with the parcel, not a coverage figure: it is said so and nothing is computed from it.
  const mappedExceedsLot = type !== "fence" && input.existing && area !== undefined && area > 0 && input.existing.mappedFootprintSqFt > area;
  if (mappedExceedsLot) {
    unresolved.push({ text: `The mapped building outlines add up to about ${Math.round((input.existing!.mappedFootprintSqFt / area!) * 100)}% of the lot, more than the lot itself, so the building map and the parcel boundary disagree and no mapped figure is relied on here. ${OUTLINE_CAVEAT}` });
    missing.push("a consistent measure of the existing buildings");
    verification.push({ tier: 1, text: "The mapped buildings add up to more than the lot: confirm the lot lines and the buildings with a survey." });
  } else if (type !== "fence" && input.existing && area !== undefined && area > 0 && input.existing.mappedFootprintSqFt / area >= LITTLE_OPEN_GROUND_FRACTION) {
    constraints.push({ text: `Mapped roof outlines cover about ${Math.round((input.existing.mappedFootprintSqFt / area) * 100)}% of the lot, which is a prompt to confirm how much open ground there is, not a measure of it. ${type === "adu" ? "An ADU inside an existing building would not need open ground. " : ""}${OUTLINE_CAVEAT}` });
  }

  // Lot coverage applies to every structure on the lot, not only to ADUs.
  const coverage = COVERAGE_RULE[type] ? specOf(resolution.rules, COVERAGE_RULE[type]!) : undefined;
  // A governed standard that is expected for this zone but is not among the rules read is said, never silently dropped (class-level fix for round-2/3 "rule completeness fails open").
  const nrInvolved = input.zoning.lotZones.some((z) => z.designation.family === ZoneFamily.NR);
  if (!coverage && COVERAGE_RULE[type] && nrInvolved) {
    unresolved.push({ text: "The lot-coverage rule for this zone could not be read for this report, so lot coverage was not checked." });
    missing.push("the lot-coverage rule");
    verification.push({ tier: 2, text: "Ask SDCI for the lot-coverage limit and confirm the existing buildings against it." });
  }
  if (coverage) {
    const cited = { citation: citationOf(coverage.rule)!, ruleId: coverage.rule.id };
    if (area === undefined || !input.existing) {
      const why = area === undefined ? "The lot area could not be computed" : input.existingUnavailableReason ?? "Existing buildings could not be mapped";
      unresolved.push({ text: `${why}, so the lot-coverage room left could not be checked.`, ...cited });
      missing.push(area === undefined ? "the lot area" : "the existing buildings");
      verification.push({ tier: 2, text: "Confirm the lot coverage of the existing buildings against the lot-coverage limit." });
    } else if (mappedExceedsLot) {
      // stated above: an outline total larger than the lot is not compared with a limit
    } else {
      const mapped = input.existing.mappedFootprintSqFt;
      // The percentage is the row's own where it carries one (the ADU row); the screening engine compares at 50% or 60%, so any other figure is not evaluated.
      const rowPercent = type === "adu" ? specNumber(coverage.spec["maxPercent"]) : undefined;
      if (type === "adu" && rowPercent === undefined) {
        // The row is present but its percentage is not a number: nothing is compared, rather than falling back to a figure the row does not carry.
        unresolved.push({ text: "The lot-coverage percentage in the rule could not be read, so the mapped buildings were not compared with it.", ...cited });
        missing.push("the lot-coverage limit");
      } else if (rowPercent !== undefined && rowPercent !== 50) {
        unresolved.push({ text: `The lot-coverage percentage in the rule (${rowPercent}%) is not one this report can compare the mapped buildings with.`, ...cited });
        missing.push("the lot-coverage limit");
      } else if (countedAreaUnknown) {
        // How much of the lot counts decides both the limit and its minimum floor, so neither an exceedance nor room left is stated from the whole-lot figure.
        unresolved.push({ text: `Lot coverage may generally not exceed 50% of the lot area that counts, which leaves out certain critical-area land, and a minimum allowance applies where such land is excluded. Mapped roof outlines cover about ${sf(mapped)} sq ft (${Math.round((mapped / area) * 100)}% of the whole lot). How much of the lot counts was not established, so whether coverage is over the limit or what room is left was not determined. ${OUTLINE_CAVEAT}`, ...cited });
        missing.push(COUNTED_AREA_UNKNOWN);
        verification.push({ tier: 2, text: "Confirm the lot coverage of the existing buildings against the lot-coverage limit, once it is known how much of the lot counts." });
      } else {
        const { band, limitSqFt } = coverageBand(area, mapped, 50);
        const stated = `Lot coverage may generally not exceed 50% of the lot (${sf(limitSqFt)} sq ft here, if the whole lot counts: certain critical-area land, if present, is left out). Mapped roof outlines cover about ${sf(mapped)} sq ft (${Math.round((mapped / area) * 100)}%)`;
        if (band === "OVER_STANDARD" || band === "OVER_SPECIAL") {
          coverageOver = true;
          const higher = HIGHER_COVERAGE_RULES.flatMap((t) => specOf(resolution.rules, t)?.rule ?? []);
          const beyond = higher.length === 0
            ? "that limit; whether a higher allowance applies to this development is not determined here"
            : band === "OVER_SPECIAL"
              ? "that limit and also over the 60% limit that only certain developments qualify for"
              : "that limit; a 60% limit applies only to certain developments, which is not determined here";
          constraints.push({ text: `${stated}, which appears to be over ${beyond}. ${OUTLINE_CAVEAT}`, citation: citationOf(coverage.rule, ...higher)!, ruleId: coverage.rule.id, ...(higher.length > 0 ? { alsoRuleIds: higher.map((r) => r.id) } : {}) });
          verification.push({ tier: 1, text: "Confirm the lot coverage of the existing buildings (a survey or SDCI): the mapped outlines appear to be over the lot-coverage limit." });
        } else {
          const room = limitSqFt - mapped;
          if (band === "LIMITED") {
            constraints.push({ text: `${stated}. Against the lot-area figure that is the base reference here, the mapped outlines are within about ${sf(Math.max(0, room))} sq ft of it; that is a rough map-based comparison, not surveyed coverage, not regulatory room, and not usable space. ${OUTLINE_CAVEAT}`, ...cited });
            verification.push({ tier: 2, text: "Coverage looks limited by the mapped outlines: confirm the lot coverage of the existing buildings before planning." });
          } else favorable.push({ text: `${stated}. Against that base reference the mapped outlines are about ${sf(room)} sq ft under it; this is a rough map-based comparison, not surveyed coverage and not a measure of usable space.`, ...cited });
        }
      }
    }
  }

  // A deck's own row says only which decks count toward coverage, so no limit or room is stated for it.
  const deckCounts = type === "deck" ? specOf(resolution.rules, "DECK_D2_LOT_COVERAGE_THRESHOLD") : undefined;
  if (deckCounts) {
    unresolved.push({ text: "A deck high enough to count toward lot coverage is not checked against the lot's coverage limit here.", citation: citationOf(deckCounts.rule)!, ruleId: deckCounts.rule.id });
    if (coverageOverElsewhere) verification.push({ tier: 2, text: "Before planning a raised deck, confirm the lot coverage of the existing buildings." });
    // The missing fact still bars an affirmative answer, as it does for the projects whose coverage is computed.
    if (area === undefined) missing.push("the lot area");
    else if (!input.existing) missing.push("the existing buildings");
  }

  const unreadable = unreadableStandards(type, resolution.rules);
  if (unreadable.length > 0) {
    unresolved.push({ text: `A standard that applies here could not be read for this report (${unreadable.join("; ")}).` });
    missing.push("a standard that applies here");
  }

  // Floor area ratio: the limit is plain arithmetic on a rule figure; the room left needs floor area no mapped fact provides.
  const nrFar = type === "adu" ? specOf(resolution.rules, "ADU_A7_FLOOR_AREA_RATIO") : undefined;
  const mfFar = specOf(resolution.rules, type === "adu" ? "ADU_MF_FAR" : "MF_FAR");
  const fixedFar = nrFar ?? mfFar;
  if (!fixedFar && type === "adu" && nrInvolved) {
    unresolved.push({ text: "The floor area limit for this zone could not be read for this report, so it was not checked." });
    missing.push("the floor area limit");
    verification.push({ tier: 2, text: "Ask SDCI for the floor area limit and add up the existing chargeable floor area against it." });
  }
  if (fixedFar) {
    const cited = { citation: citationOf(fixedFar.rule)!, ruleId: fixedFar.rule.id };
    const nr = nrFar && area !== undefined ? neighborhoodResidentialFarSqFt(nrFar.spec, area) : undefined;
    const far = nr?.far ?? (mfFar ? specNumber(mfFar.spec["far"]) : undefined);
    const limitSqFt = nr?.limitSqFt ?? (far !== undefined && area !== undefined && !nrFar ? far * area : undefined);
    // A row with `floorPhrase` states the lowest the limit can be; the real one rises with the mapped height.
    const isMinimum = !nrFar && specString(fixedFar.spec["floorPhrase"]) !== undefined;
    const stacked = !nrFar ? specNumber(fixedFar.spec["farStacked"]) : undefined;
    const stackedText = stacked !== undefined && area !== undefined ? `; ${stacked === 1 ? "equal to the lot area" : `${stacked} times the lot`} (about ${sf(stacked * area)} sq ft) for stacked dwelling units` : "";
    const scenario = "for one house and one ADU (two dwelling units in total; with more units the figure is different)";
    const smallLot = nr?.smallLotFloorSqFt !== undefined ? `, the greater of ${sf(nr.byRatioSqFt)} sq ft and the ${sf(nr.smallLotFloorSqFt)} sq ft small-lot figure` : "";
    if (nr) limits.push({ label: "Floor area limit (one house and one ADU)", value: `${timesLot(nr.far)}, about ${sf(nr.limitSqFt)} sq ft of total chargeable floor area${smallLot}; ${scenario}`, placementDependent: false, ...cited });
    if (far !== undefined && limitSqFt !== undefined) {
      const lead = isMinimum ? `The floor area ratio limit is at least ${far === 1 ? "the lot area" : `${far} times the lot`} (at least ${sf(limitSqFt)} sq ft of total chargeable floor area; higher where the mapped height limit is higher).` : `The floor area ratio limit ${nrFar ? `${scenario} ` : ""}is ${timesLot(far).replace("Equal", "equal")}, about ${sf(limitSqFt)} sq ft of total chargeable floor area${smallLot}${stackedText}${!nrFar && specString(fixedFar.spec["conditionText"]) ? " (it differs in some cases; see the rules)" : ""}.`;
      const qualifier = countedAreaUnknown ? " This uses the whole lot; how much of the lot counts was not established (certain critical-area land, if present, is left out)." : "";
      const outlinesForFar = mappedExceedsLot ? undefined : input.existing?.mappedFootprintSqFt;
      unresolved.push({ text: `${lead}${qualifier} ${farContext(outlinesForFar, limitSqFt)}`, ...cited });
      verification.push({ tier: 2, text: "Add up the existing chargeable floor area of all structures (every floor) and compare it to the floor area ratio limit." });
      if (!input.existing) missing.push("the existing buildings");
      else if (!isMinimum && !mappedExceedsLot && farIsCloseToLimit(input.existing.mappedFootprintSqFt, limitSqFt)) {
        constraints.push({ text: "Floor area may be limited: the mapped roof outlines alone are half or more of the floor area figure above, and roof area is not chargeable floor area, but the floors above ground could bring the total close to it.", ...cited });
      }
    } else {
      missing.push(area === undefined ? "the lot area" : "the floor area limit");
    }
  }

  // Neighborhood Residential: the floor area limit covers every structure on the lot (SMC 23.44.050.B, with no exemption for a garage or shed), so it bears on
  // these too. Their rule sets carry no row for it, so the ADU set's row is the source of the citation; no figure is stated, since it depends on the unit count.
  const wholeLotFar = (type === "garage" || type === "shed") && !fixedFar ? specOf(resolveApplicableRules({ zoning: input.zoning, candidateRules: input.rulesByProject.adu ?? [] }).rules, "ADU_A7_FLOOR_AREA_RATIO") : undefined;
  if (!wholeLotFar && !fixedFar && (type === "garage" || type === "shed") && nrInvolved) {
    unresolved.push({ text: "The floor area limit for this zone could not be read for this report, so it was not checked." });
    missing.push("the floor area limit");
  }
  if (wholeLotFar) {
    unresolved.push({ text: `A floor area limit applies to all structures on the lot together, a new ${type} included. The limit depends on how many dwelling units the lot has, and the existing floor area is not known, so the room left was not checked.`, citation: citationOf(wholeLotFar.rule)!, ruleId: wholeLotFar.rule.id });
    verification.push({ tier: 2, text: "Add up the existing chargeable floor area of all structures (every floor) and compare it to the floor area ratio limit." });
  }

  // Placement is not repeated under every opportunity: limits that depend on it are flagged in each rules table, and it is stated once for the whole report.
  const hasPlacementLimits = limits.some((l) => l.placementDependent);

  // Property-wide constraints that bear on this opportunity.
  if (wide.mappedNames.length > 0) constraints.push({ text: `Seattle's critical-area maps mark this property for ${wordList(wide.mappedNames)} (see Property constraints). Whether and how that affects this project needs checking with SDCI; critical areas can limit where and what you can build.` });
  if (input.ecaFindings === undefined) {
    unresolved.push({ text: "Seattle's critical-area maps could not be retrieved, so whether a critical area is mapped on this property is not known." });
    missing.push("whether a critical area is mapped on the property");
  }
  if (wide.indeterminate.length > 0) {
    unresolved.push({ text: "Some critical-area mapping for this property was indeterminate (see Property constraints)." });
    missing.push("whether part of the property is inside a mapped critical area");
  }
  if (!input.landmarkChecked) {
    unresolved.push({ text: "The City's landmark lookup did not answer, so whether the property is a designated landmark is not known." });
    missing.push("whether the property is a designated landmark");
  }
  if (wide.overlayNotes.length > 0) unresolved.push({ text: `The property is in ${wide.overlayNotes.join(" and ")}; rules tied to it are not covered here.` });
  // Standards that the lot's zones answer differently are not checked at all (not coverage, not density), so nothing affirmative can rest on the rest.
  if (resolution.ambiguousClaims.length > 0 || resolution.status === "AMBIGUOUS") missing.push("which zone's standards apply where you would build");
  if (input.zoning.lotGap !== undefined) missing.push("the zoning of the whole lot");

  const noun = type === "adu" ? "an ADU" : type === "shed" ? "a shed" : `a ${type}`;
  const Noun = `${noun[0]!.toUpperCase()}${noun.slice(1)}`;
  // The county record says there is a home, not how many dwelling units it has now, which the ADU answer depends on.
  const assumption = type === "adu" ? " How many dwelling units and ADUs the property has now is not checked." : "";
  const overlayCaveat = wide.overlayNotes.length > 0 ? ` Rules tied to ${wide.overlayNotes.join(" and ")} are not checked.` : "";
  const unchecked = [...new Set(missing)];
  const placementNote = type === "fence" ? FENCE_RUN_NOT_CHECKED : FIT_NOT_CHECKED;
  let status: PotentialStatus;
  let summary: string;
  if (definiteObstacle) {
    status = PotentialStatus.MAJOR_CONSTRAINT_IDENTIFIED;
    summary = definiteObstacle;
  } else if (deckCounts && coverageOverElsewhere) {
    status = PotentialStatus.REQUIRES_VERIFICATION;
    summary = "The mapped buildings appear to cover a large part of the lot, so whether a deck high enough to count toward lot coverage is allowed was not established.";
  } else if (coverageOver && (type === "shed" || type === "garage")) {
    status = PotentialStatus.REQUIRES_VERIFICATION;
    summary = `The mapped buildings appear to already be over the lot-coverage limit, so a new ${type === "shed" ? "shed" : "garage"} that adds coverage may not be allowed. Confirm the existing coverage before spending money on design.`;
  } else if (unchecked.length > 0) {
    status = PotentialStatus.REQUIRES_VERIFICATION;
    summary = `${Noun} cannot be assessed fully at the property level. Not established: ${andList(unchecked)}.`;
  } else if (constraints.length > 0 || wide.overlayNotes.length > 0) {
    status = PotentialStatus.POSSIBLE_WITH_CONSTRAINTS;
    summary = `${
      coverageOver && type === "adu"
        ? "A new detached ADU or an addition may not fit within lot coverage. An ADU inside the existing house adds no new footprint, and converting an existing accessory structure has its own provisions (see the rules below) that need confirming. Exact feasibility depends on the design; whether one fits was not checked."
        : `Property-level constraints were found for ${noun}; they are listed below. ${placementNote}`
    }${overlayCaveat}${assumption}`;
  } else {
    status = PotentialStatus.STRONG_CANDIDATE;
    summary = `No lot-level rule checked here rules out ${noun}. ${placementNote}${fixedFar || wholeLotFar ? " The existing floor area, which also limits it, is not known." : ""}${assumption}`;
  }

  return { opportunity: { ...base, status, summary, favorable, constraints, unresolved, limits }, verification, ruleIds: [...new Set([...limits, ...favorable, ...constraints, ...unresolved].flatMap((l) => [l.ruleId, ...(l.alsoRuleIds ?? [])]).filter((id): id is string => id !== undefined))], hasPlacementLimits, coverageOver };
}

// ---- whole property --------------------------------------------------------------------------------------------------------------------------------------------

export function assessPropertyPotential(rawInput: PropertyPotentialInput): PropertyPotentialResult {
  // The hazard retriever returns one entry per hazard: an empty list means nothing was read, never "nothing mapped".
  const input: PropertyPotentialInput = rawInput.ecaFindings !== undefined && rawInput.ecaFindings.length === 0 ? { ...rawInput, ecaFindings: undefined as never } : rawInput;
  const zoning = input.zoning;
  const anyResolution = resolveApplicableRules({ zoning, candidateRules: input.rulesByProject.adu ?? [] });

  // Mapped critical areas (the same derivation the screening reports use): an intersection is a mapped constraint, an indeterminate mapping is unresolved,
  // and a clean map is only ever advisory.
  const mapped: PotentialFact[] = [];
  const mappedNames: string[] = [];
  const indeterminate: PotentialFact[] = [];
  const undetermined: string[] = [];
  for (const finding of input.ecaFindings ?? []) {
    if (finding.mappedIntersectionResult === MappedIntersectionResult.INTERSECTS) {
      mappedNames.push(pretty(finding.hazardType));
      // The known-slide layers include single points and scarp lines, so an "area" is not claimed for them.
      const what = finding.hazardType === "known_slides" ? "A mapped known slide (an affected area, starting point or scarp) is on this property" : `Mapped ${pretty(finding.hazardType)} area intersects this property`;
      mapped.push({ text: `${what}. Critical areas can limit where and what you can build, reduce the lot area counted for density and lot coverage, and require extra review.`, citation: "SMC Chapter 25.09 (mapping: Seattle environmentally critical areas)" });
    } else if (deriveEcaRegulatoryImplication(finding).classification === FindingClassification.REQUIRES_VERIFICATION && finding.mappedIntersectionResult === MappedIntersectionResult.INDETERMINATE) {
      undetermined.push(pretty(finding.hazardType));
      indeterminate.push({
        text:
          finding.individualLayerResult === undefined
            ? `Seattle's ${pretty(finding.hazardType)} map did not answer for this report, so whether it applies to this property is not known.`
            : `Mapped ${pretty(finding.hazardType)} data could not confidently place this property inside or outside the mapped area.`,
      });
    }
  }

  // The hazard retriever answers for every hazard; a list that lacks one did not look it up, and that is stated, never read as clean.
  if (input.ecaFindings !== undefined) {
    const present = new Set(input.ecaFindings.map((f) => f.hazardType));
    for (const expected of EXPECTED_HAZARD_TYPES) {
      if (present.has(expected)) continue;
      undetermined.push(pretty(expected));
      indeterminate.push({ text: `Seattle's ${pretty(expected)} map was not part of the lookup for this report, so whether it applies to this property is not known.` });
    }
  }

  const overlayNotes: string[] = [];
  if (zoning.overlays.shorelineDistrict) overlayNotes.push("a shoreline district");
  if (zoning.overlays.historicDistrict) overlayNotes.push("a historic district");
  if (zoning.overlays.landmarkParcel) overlayNotes.push("a designated landmark parcel");
  for (const label of zoning.overlays.overlayLabels) overlayNotes.push(`the ${label} overlay`);
  for (const z of zoning.lotZones) if (z.designation.majorInstitutionOverlay) overlayNotes.push("a Major Institution Overlay");
  // Seattle's layer can cover one lot with several polygons of the same zone (they differ only in overlay attributes): that is one zone, not a split lot.
  const zoneShares = [...zoning.lotZones.reduce((m, z) => m.set(z.designation.raw, { label: z.designation.raw, share: (m.get(z.designation.raw)?.share ?? 0) + z.fraction, familyName: ZONE_FAMILY_INFO[z.designation.family].name }), new Map<string, { label: string; share: number; familyName: string }>()).values()].sort((a, b) => b.share - a.share);
  const wide: PropertyWide = { mapped, mappedNames, indeterminate, overlayNotes: [...new Set(overlayNotes)], splitZones: zoneShares.length > 1 };

  // In order, so a later opportunity can be cautious about coverage an earlier one (with its own rule row) found to be over the limit.
  const results: ReturnType<typeof assessOpportunity>[] = [];
  for (const type of OPPORTUNITY_ORDER) results.push(assessOpportunity(type, input, wide, true, results.some((r) => r.coverageOver === true)));
  const opportunities = results.map((r) => r.opportunity);

  // What can be drilled into: a detailed screening of a specific design, only where the zone's rules are covered.
  for (const o of opportunities) {
    o.drillDown = { projectType: o.type, available: o.status !== PotentialStatus.NOT_APPLICABLE && o.status !== PotentialStatus.NOT_YET_SUPPORTED && o.drillDown.available, ...(o.drillDown.unavailableReason ? { unavailableReason: o.drillDown.unavailableReason } : {}) };
  }

  const propertyConstraints: PotentialFact[] = [...mapped, ...indeterminate];
  if (wide.splitZones) {
    propertyConstraints.push({ text: `The property is in more than one zone (${zoneShares.map((z) => `${z.label}, ${Math.round(z.share * 100)}%`).join("; ")}). Standards that differ between them depend on where you build.` });
  }
  for (const note of wide.overlayNotes) propertyConstraints.push({ text: `The property is in ${note}. Rules tied to it are not covered by Permit Preflight.` });

  // What to investigate, most consequential first, each stated once.
  const tiered: Tiered[] = [];
  if (mapped.length > 0) tiered.push({ tier: 1, text: "Ask SDCI how the mapped critical area affects what you can build and the lot area counted for density and lot coverage." });
  if (undetermined.length > 0) tiered.push({ tier: 1, text: `Ask SDCI whether the property is in a mapped area for ${undetermined.join(", ")}: the maps could not settle it for this report.` });
  if (!input.landmarkChecked) tiered.push({ tier: 1, text: "Confirm with the City whether the property is a designated landmark: that lookup did not answer for this report." });
  if (wide.overlayNotes.length > 0) tiered.push({ tier: 1, text: `Ask SDCI which rules apply because the property is in ${wordList(wide.overlayNotes)}: Permit Preflight does not check them.` });
  for (const r of results) tiered.push(...r.verification);
  if (!input.existing) tiered.push({ tier: 2, text: "Confirm the existing buildings on the property (Seattle's building outlines could not be retrieved)." });
  const supportedTitles = results.filter((r) => r.hasPlacementLimits).map((r) => r.opportunity.type);
  if (supportedTitles.length > 0) {
    tiered.push({ tier: 3, text: `When a project is in mind, screen that specific design (${supportedTitles.map((t) => (t === "adu" ? "ADU" : t)).join(", ")}) on this property to check it against the setbacks, separation and height limits shown here (the result depends on where it would stand).` });
  }
  if (input.ecaFindings === undefined) tiered.push({ tier: 1, text: "Seattle's critical-area maps could not be retrieved for this report: ask SDCI whether the property has a mapped critical area before relying on anything here." });
  tiered.push({ tier: 4, text: "Seattle's critical-area maps are advisory and cannot rule a critical area out; confirm with SDCI if you plan to spend money on design." });
  const verification = new Set<string>(tiered.sort((a, b) => a.tier - b.tier).map((t) => t.text));

  const limitations: string[] = [
    "Setbacks, separations and heights at a lot line depend on exactly where a structure would stand. They are shown as limits here and are not answered until a specific design is screened.",
    "Existing building footprints come from Seattle's aerial roof-outline map, which can differ from the area the code counts in either direction and may not show recent construction or demolition.",
    input.ecaFindings === undefined ? "Seattle's critical-area maps could not be retrieved for this report, so nothing is stated about what is mapped on the property." : "Seattle's critical-area maps are advisory. A property with none mapped can still have one.",
  ];
  if (!input.landmarkChecked) limitations.push("Whether the property is a designated landmark could not be retrieved for this report.");
  limitations.push("Other standards that can apply are not part of this report, for example required amenity area, tree protection, design standards, wall-specific fence conditions, and accessory-structure height where a structure stands in a required setback. Ask SDCI for the full list that applies.");
  limitations.push("The property's use is taken from King County's record. How many dwelling units and ADUs it has now is not checked.");
  if (overlayNotes.length > 0) limitations.push("Rules tied to overlays and districts (shoreline, historic, landmark, institutional) are not part of this report.");
  for (const o of opportunities) if (o.status === PotentialStatus.NOT_YET_SUPPORTED) limitations.push(`${o.title}: Permit Preflight does not yet cover this zone's rules for it.`);

  // What stands out as difficult, beyond any major constraint: stated once.
  const otherWide = wide.splitZones || wide.overlayNotes.length > 0;
  const difficulties = [
    ...(mappedNames.length > 0 ? [`Seattle's critical-area maps mark this property for ${wordList(mappedNames)}. A mapped area intersects the property (how much of it is not stated here); whether and how it affects each project below needs checking with SDCI.${otherWide ? " See Property constraints for what else applies." : ""}`] : []),
    ...(results.some((r) => r.coverageOver) ? ["The mapped existing buildings appear to be over the lot-coverage limit, which affects anything that adds coverage."] : []),
  ];

  const statusCounts = Object.fromEntries(Object.values(PotentialStatus).map((s) => [s, opportunities.filter((o) => o.status === s).length])) as PropertyPotentialResult["statusCounts"];

  const area = input.lotAreaSqFt;
  const overview: PropertyOverview = {
    zoning: {
      status: !zoning.available ? "UNAVAILABLE" : anyResolution.status,
      designations: zoneShares,
      ...(zoning.lotGap ? { note: zoning.lotGap } : !zoning.available && zoning.unavailableReason ? { note: zoning.unavailableReason } : {}),
    },
    ...(area !== undefined ? { lotAreaSqFt: area } : {}),
    presentUse: input.presentUse.label ? readableUse(input.presentUse.label) : "Not recorded",
    existing: input.existing
      ? { available: true, buildingCount: input.existing.buildingCount, mappedFootprintSqFt: input.existing.mappedFootprintSqFt, ...(area ? { mappedCoveragePercent: Math.round((input.existing.mappedFootprintSqFt / area) * 100) } : {}), caveat: input.existing.caveat }
      : { available: false, ...(input.existingUnavailableReason ? { unavailableReason: input.existingUnavailableReason } : {}) },
    mappedConstraints: mapped,
    mappedConstraintsChecked: input.ecaFindings !== undefined,
    ...(undetermined.length > 0 ? { undeterminedHazards: { names: undetermined, of: Math.max(input.ecaFindings!.length, EXPECTED_HAZARD_TYPES.length) } } : {}),
    landmarkChecked: input.landmarkChecked,
    overlayNotes: wide.overlayNotes,
  };

  const ruleVersionsUsed = [...new Set(results.flatMap((r) => r.ruleIds))];
  return { version: 1, parcelId: input.parcelId, difficulties, overview, opportunities, propertyConstraints, verificationItems: [...verification], coverageLimitations: limitations, statusCounts, ruleVersionsUsed };
}
