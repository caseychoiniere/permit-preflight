/**
 * Property Development Potential assessment. Pure: given the property's zoning, parcel facts and the ACTIVE rules each project type already uses, summarize what
 * each supported opportunity looks like at the PROPERTY level. It composes the existing zoning layer (purchase eligibility, rule resolution) and reads limits from
 * ACTIVE rule rows; it contains no regulatory threshold of its own except two judgement margins, named and explained below.
 *
 * What it does not do: answer anything that depends on where a structure would stand. Such limits (setbacks, separation) are listed as limits, flagged as
 * placement-dependent, and never judged. Unknowns are never turned into negative conclusions: an unknown stays "needs verification".
 */

import type { RegulatoryRule } from "../regulatory-rule-governance/types.js";
import { deriveEcaRegulatoryImplication } from "../regulatory-rules-engine/eca-implication.js";
import { FindingClassification } from "../regulatory-rules-engine/types.js";
import { MappedIntersectionResult } from "../spatial-analysis/types.js";
import type { CriticalAreaFinding } from "../spatial-analysis/types.js";
import { PROJECT_NOUN_PLURAL } from "../zoning/core-claims.js";
import type { CoreProjectType } from "../zoning/core-claims.js";
import { ZONE_FAMILY_INFO } from "../zoning/designation.js";
import { evaluatePurchaseEligibility } from "../zoning/eligibility.js";
import { resolveApplicableRules } from "../zoning/resolve.js";
import type { ZoningContext } from "../zoning/context.js";
import { extractLimits, specNumber, specObject, specOf } from "./limits.js";
import { OPPORTUNITY_ORDER, OPPORTUNITY_TITLE, PotentialStatus } from "./types.js";
import type { LimitRow, Opportunity, OpportunityType, PotentialFact, PropertyOverview, PropertyPotentialResult } from "./types.js";

/** What to investigate, most consequential first: 1 the zoning or a fact the property-level answer rests on, 2 limits the lot-level arithmetic cannot settle, 3 settling placement, 4 standing advisories. */
interface Tiered {
  tier: 1 | 2 | 3 | 4;
  text: string;
}

/** Remaining lot-coverage room below this share of the limit is called limited (a judgement margin, not a code figure). */
const LIMITED_HEADROOM_FRACTION = 0.15;
/**
 * Seattle's building outlines are aerial roof edges, which over-count the wall-line area the code counts (eaves, overhangs). Only existing mapped coverage at least this
 * multiple of the lot-coverage limit is treated as a definite obstacle: no plausible roof-edge over-count is half again as large as the real figure. Anything
 * between "at the limit" and this stays "may already be at the limit", a verification item.
 */
const MAPPED_COVERAGE_DEFINITE_MULTIPLE = 1.5;
/**
 * Floors above and below ground are not mapped, so the room left under a floor-area limit is never stated. But if the mapped footprints ALONE already use this share
 * of the limit, one more floor on the existing buildings could reach it: the report then says floor area may be limited instead of calling the property a strong candidate.
 */
const FAR_FOOTPRINT_CAUTION_FRACTION = 0.5;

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
  /** The ACTIVE rules each project type uses. */
  rulesByProject: Record<CoreProjectType, RegulatoryRule[]>;
}

const sf = (n: number): string => Math.round(n).toLocaleString("en-US");
const pretty = (hazard: string): string => hazard.replace(/_/g, " ").toLowerCase();
const stripCharge = (message: string): string => message.replace(/\s*Nothing was charged\.?\s*$/i, "").trim();

// ---- lot-level arithmetic read from rule specs -----------------------------------------------------------------------------------------------------------

interface DensityOutcome {
  /** Dwelling units the lot area allows by the base formula. */
  byFormula: number;
  /** "ALLOWS" two units (a house and one ADU); "CONDITIONAL" only under a small- or mid-lot allowance that needs conditions; "BLOCKS" neither. */
  forHouseAndAdu: "ALLOWS" | "CONDITIONAL" | "BLOCKS";
  note?: string;
}

/** SMC 23.44.060.D: one dwelling unit per `lotSqFtPerUnit` of lot area (a fraction over the rounding threshold rounds up), with allowances for smaller lots. */
function neighborhoodResidentialDensity(spec: Record<string, unknown>, area: number): DensityOutcome | undefined {
  const per = specNumber(spec["lotSqFtPerUnit"]);
  const roundUp = specNumber(spec["roundUpFractionOver"]);
  if (per === undefined || roundUp === undefined) return undefined;
  const exact = area / per;
  const whole = Math.floor(exact);
  const byFormula = whole + (exact - whole > roundUp + 1e-9 ? 1 : 0);
  if (byFormula >= 2) return { byFormula, forHouseAndAdu: "ALLOWS" };
  const smallMax = specNumber(spec["smallLotMaxSqFt"]);
  const smallUnits = specNumber(spec["smallLotMaxUnits"]);
  const midMax = specNumber(spec["midLotMaxSqFt"]);
  const midUnits = specNumber(spec["midLotMaxUnits"]);
  if (smallMax !== undefined && smallUnits !== undefined && area < smallMax && smallUnits >= 2) {
    return { byFormula, forHouseAndAdu: "CONDITIONAL", note: `a lot under ${sf(smallMax)} sq ft may have up to ${smallUnits} units, which requires that the lot contain no critical-area land` };
  }
  if (midMax !== undefined && midUnits !== undefined && area < midMax && midUnits >= 2) {
    return { byFormula, forHouseAndAdu: "CONDITIONAL", note: `a lot under ${sf(midMax)} sq ft may qualify for up to ${midUnits} units under conditions Permit Preflight does not establish` };
  }
  return { byFormula, forHouseAndAdu: "BLOCKS" };
}

/** Floor area ratio with a house and one ADU (two dwelling units) under the Neighborhood Residential bands (SMC 23.44.011), as the ADU evaluator applies them. */
function neighborhoodResidentialFarSqFt(spec: Record<string, unknown>, area: number): { far: number; limitSqFt: number } | undefined {
  const bandsRaw = Array.isArray(spec["bands"]) ? (spec["bands"] as unknown[]) : [];
  const bands = bandsRaw.map((b) => ({ far: specNumber(specObject(b)?.["far"]), over: specNumber(specObject(b)?.["overSqFtPerUnit"]) })).filter((b): b is { far: number; over: number } => b.far !== undefined && b.over !== undefined);
  const denser = specNumber(spec["denserFar"]);
  const smallArea = specNumber(spec["smallLotAreaSqFt"]);
  const smallMin = specNumber(spec["smallLotMinChargeableSqFt"]);
  if (bands.length === 0 || denser === undefined || smallArea === undefined || smallMin === undefined) return undefined;
  const perUnit = area / 2;
  const band = [...bands].sort((a, b) => b.over - a.over).find((b) => perUnit > b.over);
  const far = band ? band.far : denser;
  const byRatio = far * area;
  return { far, limitSqFt: area < smallArea ? Math.max(byRatio, smallMin) : byRatio };
}

/** Scale for a floor-area limit: how much of it the mapped footprints alone would use. Floors above and below ground are not mapped, so the room left is never stated. */
function farIsCloseToLimit(mappedFootprintSqFt: number | undefined, limitSqFt: number): boolean {
  return mappedFootprintSqFt !== undefined && limitSqFt > 0 && mappedFootprintSqFt / limitSqFt >= FAR_FOOTPRINT_CAUTION_FRACTION;
}

function farContext(mappedFootprintSqFt: number | undefined, limitSqFt: number): string {
  if (mappedFootprintSqFt === undefined || limitSqFt <= 0) return "The existing chargeable floor area (all floors) is not known, so the room left could not be determined.";
  return `The mapped building footprints alone are about ${sf(mappedFootprintSqFt)} sq ft (${Math.round((mappedFootprintSqFt / limitSqFt) * 100)}% of that limit); floors above and below ground are not mapped, so the room left could not be determined.`;
}

// ---- opportunity assessment -----------------------------------------------------------------------------------------------------------------------------------

interface PropertyWide {
  mapped: PotentialFact[];
  indeterminate: PotentialFact[];
  overlayNotes: string[];
  splitZones: boolean;
}

function assessOpportunity(type: OpportunityType, input: PropertyPotentialInput, wide: PropertyWide, drillDownAvailable: boolean): { opportunity: Opportunity; verification: Tiered[]; ruleIds: string[]; hasPlacementLimits?: boolean } {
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
  const ruleIds = [...new Set(limits.map((l) => l.ruleId).filter((id): id is string => id !== undefined))];
  const favorable: PotentialFact[] = [];
  const constraints: PotentialFact[] = [];
  const unresolved: PotentialFact[] = [];
  const verification: Tiered[] = [];
  let definiteObstacle: string | undefined;

  const familyNames = [...new Set(resolution.lotZones.map((z) => ZONE_FAMILY_INFO[z.family].name))];
  const zoneText = `${familyNames.join(" and ")} zoning`;
  favorable.push(
    type === "adu"
      ? { text: `ADUs are an allowed residential use in this zoning context (${zoneText}).`, citation: "SMC 23.42.022.A" }
      : { text: `${plural[0]!.toUpperCase()}${plural.slice(1)} are an accessory use handled by the development standards of ${zoneText}; the limits that apply here are listed below.` }
  );

  // Where the property is in more than one zone, a standard the zones answer differently is not settled at the property level.
  // Stated once, not once per standard: a split lot would otherwise list a dozen near-identical lines.
  if (resolution.ambiguousClaims.length > 0) {
    const names = [...new Set(resolution.ambiguousClaims.map((c) => c.subject.split(" - ")[0]!.trim()))];
    const shown = names.slice(0, 3).join(", ");
    unresolved.push({ text: `The property is in more than one zone, and ${names.length} standard${names.length === 1 ? " is" : "s are"} answered differently in them (${shown}${names.length > 3 ? ", and others" : ""}). Which applies depends on where you build.` });
    verification.push({ tier: 1, text: "The property is in more than one zone: confirm which zone's standards apply where you would build." });
  }

  const area = input.lotAreaSqFt;
  if (type === "adu") {
    const addRow = (row: LimitRow) => limits.push(row);
    const density = specOf(resolution.rules, "ADU_A1_COUNT_AND_DENSITY");
    if (density && area !== undefined) {
      const d = neighborhoodResidentialDensity(density.spec, area);
      if (d) {
        const fact = (text: string): PotentialFact => ({ text, citation: "SMC 23.44.060", ruleId: density.rule.id });
        if (d.forHouseAndAdu === "ALLOWS") {
          favorable.push(fact(`This lot's area (${sf(area)} sq ft) supports up to ${d.byFormula} dwelling units in total, counting the existing house and ADUs. How many exist now is not known.`));
          verification.push({ tier: 2, text: "Confirm how many dwelling units the property has now: density counts them together with any ADU." });
        } else if (d.forHouseAndAdu === "CONDITIONAL") {
          unresolved.push(fact(`This lot's area (${sf(area)} sq ft) supports ${d.byFormula} dwelling unit${d.byFormula === 1 ? "" : "s"} by the base density formula; an ADU would make at least two. ${d.note}.`));
          verification.push({ tier: 2, text: "Confirm with SDCI whether a small-lot or mid-lot unit allowance applies (it requires that no critical-area land is on the lot)." });
        } else {
          definiteObstacle = `This lot's area (${sf(area)} sq ft) supports ${d.byFormula} dwelling unit${d.byFormula === 1 ? "" : "s"} by the density formula, and an ADU would make at least two (no small-lot allowance covers it).`;
          constraints.push({ text: definiteObstacle, citation: "SMC 23.44.060", ruleId: density.rule.id });
        }
      }
    } else if (density && area === undefined) {
      unresolved.push({ text: "The lot area could not be computed, so the dwelling-unit density an ADU must fit within could not be checked.", ruleId: density.rule.id });
    }

    const coverage = specOf(resolution.rules, "ADU_A6_LOT_COVERAGE");
    const pct = specNumber(coverage?.spec["maxPercent"]);
    if (coverage && pct !== undefined && area !== undefined) {
      const limit = (pct / 100) * area;
      if (input.existing) {
        const headroom = limit - input.existing.mappedFootprintSqFt;
        const text = `Lot coverage may not exceed ${pct}% of the lot (${sf(limit)} sq ft here). Mapped existing buildings cover about ${sf(input.existing.mappedFootprintSqFt)} sq ft (${Math.round((input.existing.mappedFootprintSqFt / area) * 100)}%)`;
        if (input.existing.mappedFootprintSqFt >= MAPPED_COVERAGE_DEFINITE_MULTIPLE * limit) {
          definiteObstacle = `${text}, far past the limit, more than outline over-counting could explain.`;
          constraints.push({ text: definiteObstacle, citation: "SMC 23.44.010", ruleId: coverage.rule.id });
        } else if (headroom <= 0) {
          constraints.push({ text: `${text}, which is at or past the limit. Roof-edge outlines over-count the area the code counts, so the true figure may be lower.`, citation: "SMC 23.44.010", ruleId: coverage.rule.id });
          verification.push({ tier: 1, text: "Confirm the lot coverage of the existing buildings (a survey or SDCI): the mapped outlines may already be at the limit." });
        } else if (headroom < LIMITED_HEADROOM_FRACTION * limit) {
          constraints.push({ text: `${text}, leaving at least about ${sf(headroom)} sq ft of room. That is limited.`, citation: "SMC 23.44.010", ruleId: coverage.rule.id });
        } else {
          favorable.push({ text: `${text}, leaving at least about ${sf(headroom)} sq ft of lot-coverage room (outlines over-count, so the real room is likely larger).`, citation: "SMC 23.44.010", ruleId: coverage.rule.id });
        }
      } else {
        unresolved.push({ text: `Lot coverage may not exceed ${pct}% of the lot (${sf(limit)} sq ft here). ${input.existingUnavailableReason ?? "Existing buildings could not be mapped"}, so the room left could not be checked.`, ruleId: coverage.rule.id });
        verification.push({ tier: 2, text: "Confirm the lot coverage of the existing buildings against the lot-coverage limit." });
      }
    }

    // Floor area ratio: the limit is plain arithmetic on a rule figure; the room left needs floor area no mapped fact provides.
    const nrFar = specOf(resolution.rules, "ADU_A7_FLOOR_AREA_RATIO");
    const mfFar = specOf(resolution.rules, "ADU_MF_FAR");
    if (area !== undefined && nrFar) {
      const far = neighborhoodResidentialFarSqFt(nrFar.spec, area);
      if (far) {
        addRow({ label: "Floor area limit with one ADU", value: `${far.far} times the lot, about ${sf(far.limitSqFt)} sq ft of total chargeable floor area`, citation: "SMC 23.44.011", ruleId: nrFar.rule.id, placementDependent: false });
        unresolved.push({ text: `The floor area ratio limit with one ADU is about ${sf(far.limitSqFt)} sq ft in total. ${farContext(input.existing?.mappedFootprintSqFt, far.limitSqFt)}`, ruleId: nrFar.rule.id });
        verification.push({ tier: 2, text: "Add up the existing chargeable floor area of all structures (every floor) and compare it to the floor area ratio limit." });
        if (farIsCloseToLimit(input.existing?.mappedFootprintSqFt, far.limitSqFt)) {
          constraints.push({ text: "Floor area may be limited: the mapped footprints alone already use half or more of the floor area limit, so the floors above ground could bring the total close to it.", citation: "SMC 23.44.011", ruleId: nrFar.rule.id });
        }
      }
    } else if (area !== undefined && mfFar) {
      const far = specNumber(mfFar.spec["far"]);
      if (far !== undefined) {
        unresolved.push({ text: `The floor area ratio limit is ${far} times the lot, about ${sf(far * area)} sq ft of total chargeable floor area. ${farContext(input.existing?.mappedFootprintSqFt, far * area)}`, citation: "SMC 23.45.510", ruleId: mfFar.rule.id });
        verification.push({ tier: 2, text: "Add up the existing chargeable floor area of all structures (every floor) and compare it to the floor area ratio limit." });
        if (farIsCloseToLimit(input.existing?.mappedFootprintSqFt, far * area)) {
          constraints.push({ text: "Floor area may be limited: the mapped footprints alone already use half or more of the floor area limit, so the floors above ground could bring the total close to it.", citation: "SMC 23.45.510", ruleId: mfFar.rule.id });
        }
      }
    }
  }

  // Placement is not repeated under every opportunity: limits that depend on it are flagged in each rules table, and it is stated once for the whole report.
  const hasPlacementLimits = limits.some((l) => l.placementDependent);

  // Property-wide constraints that bear on this opportunity.
  if (wide.mapped.length > 0) constraints.push({ text: "Seattle's critical-area maps show a mapped critical area on this property (see Property constraints); it can limit where and what you can build." });
  if (wide.indeterminate.length > 0) unresolved.push({ text: "Some critical-area mapping for this property was indeterminate (see Property constraints)." });
  if (wide.overlayNotes.length > 0) unresolved.push({ text: `The property is in ${wide.overlayNotes.join(" and ")}; rules tied to it are not covered here.` });
  // Only the ADU assessment rests on the lot area (density, lot coverage, floor area); a fence or a deck is not left unresolved by its absence.
  if (area === undefined && type === "adu") unresolved.push({ text: "The lot area could not be computed from the parcel boundary." });

  let status: PotentialStatus;
  let summary: string;
  if (definiteObstacle) {
    status = PotentialStatus.MAJOR_CONSTRAINT_IDENTIFIED;
    summary = definiteObstacle;
  } else if ((type === "adu" && area === undefined) || (input.zoning.lotGap !== undefined && resolution.status === "UNRESOLVED")) {
    status = PotentialStatus.REQUIRES_VERIFICATION;
    summary = `A fact needed to assess ${plural} at the property level could not be established${area === undefined ? " (the lot area)" : ""}; see what needs verification.`;
  } else if (constraints.length > 0 || wide.overlayNotes.length > 0 || resolution.ambiguousClaims.length > 0 || resolution.status === "AMBIGUOUS") {
    status = PotentialStatus.POSSIBLE_WITH_CONSTRAINTS;
    summary = `${title} is possible here at the property level, with constraints to work through. Exact feasibility depends on placement.`;
  } else {
    status = PotentialStatus.STRONG_CANDIDATE;
    summary = `No property-level obstacle was found for a ${type === "adu" ? "detached or attached ADU" : type}. Exact feasibility depends on placement.`;
  }

  return { opportunity: { ...base, status, summary, favorable, constraints, unresolved, limits }, verification, ruleIds, hasPlacementLimits };
}

// ---- whole property --------------------------------------------------------------------------------------------------------------------------------------------

export function assessPropertyPotential(input: PropertyPotentialInput): PropertyPotentialResult {
  const zoning = input.zoning;
  const anyResolution = resolveApplicableRules({ zoning, candidateRules: input.rulesByProject.adu ?? [] });

  // Mapped critical areas (the same derivation the screening reports use): an intersection is a mapped constraint, an indeterminate mapping is unresolved,
  // and a clean map is only ever advisory.
  const mapped: PotentialFact[] = [];
  const indeterminate: PotentialFact[] = [];
  for (const finding of input.ecaFindings ?? []) {
    if (finding.mappedIntersectionResult === MappedIntersectionResult.INTERSECTS) {
      mapped.push({ text: `Mapped ${pretty(finding.hazardType)} area intersects this property. Critical areas can limit where and what you can build, reduce the lot area counted for density and lot coverage, and require extra review.`, citation: "SMC Chapter 25.09 (mapping: Seattle environmentally critical areas)" });
    } else if (deriveEcaRegulatoryImplication(finding).classification === FindingClassification.REQUIRES_VERIFICATION && finding.mappedIntersectionResult === MappedIntersectionResult.INDETERMINATE) {
      indeterminate.push({ text: `Mapped ${pretty(finding.hazardType)} data could not confidently place this property inside or outside the mapped area.` });
    }
  }

  const overlayNotes: string[] = [];
  if (zoning.overlays.shorelineDistrict) overlayNotes.push("a shoreline district");
  if (zoning.overlays.historicDistrict) overlayNotes.push("a historic district");
  if (zoning.overlays.landmarkParcel) overlayNotes.push("a designated landmark parcel");
  for (const label of zoning.overlays.overlayLabels) overlayNotes.push(`the ${label} overlay`);
  for (const z of zoning.lotZones) if (z.designation.majorInstitutionOverlay) overlayNotes.push("a Major Institution Overlay");
  const wide: PropertyWide = { mapped, indeterminate, overlayNotes: [...new Set(overlayNotes)], splitZones: zoning.lotZones.length > 1 };

  const results = OPPORTUNITY_ORDER.map((type) => assessOpportunity(type, input, wide, true));
  const opportunities = results.map((r) => r.opportunity);

  // What can be drilled into: a detailed screening of a specific design, only where the zone's rules are covered.
  for (const o of opportunities) {
    o.drillDown = { projectType: o.type, available: o.status !== PotentialStatus.NOT_APPLICABLE && o.status !== PotentialStatus.NOT_YET_SUPPORTED && o.drillDown.available, ...(o.drillDown.unavailableReason ? { unavailableReason: o.drillDown.unavailableReason } : {}) };
  }

  const propertyConstraints: PotentialFact[] = [...mapped, ...indeterminate];
  if (wide.splitZones) {
    propertyConstraints.push({ text: `The property is in more than one zone (${zoning.lotZones.map((z) => `${z.designation.raw}, ${Math.round(z.fraction * 100)}%`).join("; ")}). Standards that differ between them depend on where you build.` });
  }
  for (const note of wide.overlayNotes) propertyConstraints.push({ text: `The property is in ${note}. Rules tied to it are not covered by Permit Preflight.` });

  // What to investigate, most consequential first, each stated once.
  const tiered: Tiered[] = [];
  if (mapped.length > 0) tiered.push({ tier: 1, text: "Ask SDCI how the mapped critical area affects what you can build and the lot area counted for density and lot coverage." });
  for (const r of results) tiered.push(...r.verification);
  if (!input.existing) tiered.push({ tier: 2, text: "Confirm the existing buildings on the property (Seattle's building outlines could not be retrieved)." });
  const supportedTitles = results.filter((r) => r.hasPlacementLimits).map((r) => r.opportunity.type);
  if (supportedTitles.length > 0) {
    tiered.push({ tier: 3, text: `When a project is in mind, screen that specific design (${supportedTitles.map((t) => (t === "adu" ? "ADU" : t)).join(", ")}) on this property to settle setbacks, separation and height at the lot lines.` });
  }
  if (input.ecaFindings === undefined) tiered.push({ tier: 1, text: "Seattle's critical-area maps could not be retrieved for this report: ask SDCI whether the property has a mapped critical area before relying on anything here." });
  tiered.push({ tier: 4, text: "Seattle's critical-area maps are advisory and cannot rule a critical area out; confirm with SDCI if you plan to spend money on design." });
  const verification = new Set<string>(tiered.sort((a, b) => a.tier - b.tier).map((t) => t.text));

  const limitations: string[] = [
    "Setbacks, separations and heights at a lot line depend on exactly where a structure would stand. They are shown as limits here and are not answered until a specific design is screened.",
    "Existing building footprints come from Seattle's aerial roof-outline map, which over-counts the area the code counts and may not show recent construction or demolition.",
    input.ecaFindings === undefined ? "Seattle's critical-area maps could not be retrieved for this report, so nothing is stated about what is mapped on the property." : "Seattle's critical-area maps are advisory. A property with none mapped can still have one.",
  ];
  if (overlayNotes.length > 0) limitations.push("Rules tied to overlays and districts (shoreline, historic, landmark, institutional) are not part of this report.");
  for (const o of opportunities) if (o.status === PotentialStatus.NOT_YET_SUPPORTED) limitations.push(`${o.title}: Permit Preflight does not yet cover this zone's rules for it.`);

  const statusCounts = Object.fromEntries(Object.values(PotentialStatus).map((s) => [s, opportunities.filter((o) => o.status === s).length])) as PropertyPotentialResult["statusCounts"];

  const area = input.lotAreaSqFt;
  const overview: PropertyOverview = {
    zoning: {
      status: !zoning.available ? "UNAVAILABLE" : anyResolution.status,
      designations: zoning.lotZones.map((z) => ({ label: z.designation.raw, share: z.fraction, familyName: ZONE_FAMILY_INFO[z.designation.family].name })),
      ...(zoning.lotGap ? { note: zoning.lotGap } : !zoning.available && zoning.unavailableReason ? { note: zoning.unavailableReason } : {}),
    },
    ...(area !== undefined ? { lotAreaSqFt: area } : {}),
    existing: input.existing
      ? { available: true, buildingCount: input.existing.buildingCount, mappedFootprintSqFt: input.existing.mappedFootprintSqFt, ...(area ? { mappedCoveragePercent: Math.round((input.existing.mappedFootprintSqFt / area) * 100) } : {}), caveat: input.existing.caveat }
      : { available: false, ...(input.existingUnavailableReason ? { unavailableReason: input.existingUnavailableReason } : {}) },
    mappedConstraints: mapped,
    mappedConstraintsChecked: input.ecaFindings !== undefined,
    overlayNotes: wide.overlayNotes,
  };

  const ruleVersionsUsed = [...new Set(results.flatMap((r) => r.ruleIds))];
  return { version: 1, parcelId: input.parcelId, overview, opportunities, propertyConstraints, verificationItems: [...verification], coverageLimitations: limitations, statusCounts, ruleVersionsUsed };
}
