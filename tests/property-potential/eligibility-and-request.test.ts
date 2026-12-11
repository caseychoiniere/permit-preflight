/**
 * The whole-property report is sold only when at least one development opportunity can be assessed for the zoning; and a whole-property request is an ordinary
 * screening request that carries no details (nothing to validate, nothing to place).
 */
import { describe, expect, it } from "vitest";
import { afterEach, vi } from "vitest";
import { fetchPresentUse } from "../../src/property-intelligence/king-county-present-use.js";
import { propertyPotentialEligibility, withPresentUse } from "../../src/zoning/eligibility-service.js";
import { classifyPresentUse } from "../../src/property-potential/present-use.js";
import { evaluatePurchaseEligibility } from "../../src/zoning/eligibility.js";
import { singleZoneContext, unavailableZoneContext } from "../../src/zoning/context.js";
import type { CoreProjectType } from "../../src/zoning/core-claims.js";
import type { RegulatoryRule } from "../../src/regulatory-rule-governance/types.js";
import { hydrateScreeningRequestSnapshot } from "../../src/screening-request/hydrate.js";
import { ProjectType, SUPPORTED_PROJECT_TYPES, projectDetailsSchemaFor } from "../../src/screening-request/types.js";
import { reportProductName } from "../../src/order-payment/stripe-client.js";

const rule = (project: string, zone: string, spec: Record<string, unknown>): RegulatoryRule =>
  ({ id: `${project}-${spec["ruleType"]}`, subject: "r", applicableProjectType: project, applicableZone: zone, ruleSpecification: spec, citation: { smcSections: ["x"] }, lifecycleState: "ACTIVE", caveats: [], testCases: [], verificationHistory: [], isTestOnlyFixture: true, acceptedEvidenceQuality: ["AUTHORITATIVE"] }) as unknown as RegulatoryRule;
const NR_ADU = [rule("adu", "NR", { ruleType: "ADU_A1_COUNT_AND_DENSITY" }), rule("adu", "NR", { ruleType: "ADU_A3_SETBACKS" }), rule("adu", "NR", { ruleType: "ADU_A5_HEIGHT" })];
const all = (zoning: ReturnType<typeof singleZoneContext>, rulesByType: Partial<Record<CoreProjectType, RegulatoryRule[]>>) =>
  Object.fromEntries((["shed", "garage", "fence", "deck", "adu"] as CoreProjectType[]).map((t) => [t, evaluatePurchaseEligibility({ projectType: t, zoning, activeRules: rulesByType[t] ?? [], requireAllZones: false })])) as Record<CoreProjectType, ReturnType<typeof evaluatePurchaseEligibility>>;

describe("whole-property purchase eligibility", () => {
  it("is eligible when at least one opportunity can be assessed (here only the ADU), and names what is covered", () => {
    const zoning = singleZoneContext("NR");
    const e = propertyPotentialEligibility(zoning, all(zoning, { adu: NR_ADU }));
    expect(e.eligible).toBe(true);
    if (e.eligible) expect(e.coveredClaims).toEqual(["accessory dwelling units"]);
  });
  it("is NOT eligible in a zone nothing is covered for: a plain explanation, nothing charged, never retryable", () => {
    const zoning = singleZoneContext("SM-UP 85");
    const e = propertyPotentialEligibility(zoning, all(zoning, {}));
    expect(e.eligible).toBe(false);
    if (!e.eligible) {
      expect(e.code).toBe("ZONE_NOT_YET_SUPPORTED");
      expect(e.message).toMatch(/SM-UP 85.*cannot yet assess any development opportunity.*Nothing was charged/);
      expect(e.retryable).toBe(false);
    }
  });
  it("zoning data unavailable is retryable (a data gap is never a 'no')", () => {
    const zoning = unavailableZoneContext();
    const e = propertyPotentialEligibility(zoning, all(zoning, {}));
    expect(e.eligible).toBe(false);
    if (!e.eligible) {
      expect(e.code).toBe("ZONING_UNAVAILABLE");
      expect(e.retryable).toBe(true);
    }
  });
});

describe("a whole-property request carries no project details", () => {
  it("is a supported project type with a distinct name, and it never collides with the five project types", () => {
    expect(ProjectType.PROPERTY_POTENTIAL).toBe("property-potential");
    expect(SUPPORTED_PROJECT_TYPES.has("property-potential")).toBe(true);
    expect(new Set(Object.values(ProjectType)).size).toBe(6);
  });
  it("its details schema accepts exactly the empty object and rejects anything else", () => {
    const schema = projectDetailsSchemaFor("property-potential");
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ widthFt: 10 }).success).toBe(false);
    expect(schema.safeParse(null).success).toBe(false);
  });
  it("a stored snapshot hydrates, and a snapshot that smuggles project fields is rejected", () => {
    const ok = hydrateScreeningRequestSnapshot({ workflowType: "EXISTING_PROPERTY", confirmedParcelId: "3298700485", projectType: "property-potential", projectDetails: {} });
    expect(ok.outcome).toBe("VALID");
    const bad = hydrateScreeningRequestSnapshot({ workflowType: "EXISTING_PROPERTY", confirmedParcelId: "3298700485", projectType: "property-potential", projectDetails: { widthFt: 8 } });
    expect(bad.outcome).toBe("INVALID");
  });
  it("Stripe shows the customer what they are buying", () => {
    expect(reportProductName("property-potential")).toBe("Permit Preflight Property Development Potential Report");
    expect(reportProductName("adu")).toBe("Permit Preflight Accessory Dwelling Unit Screening Report");
  });
});

describe("the county's recorded use at the purchase gate", () => {
  const sellable = { eligible: true as const, zoneLabels: ["NR"], coveredClaims: ["ADUs"], unresolvedNotes: [] };
  const use = (propertyType: string | null, presentUse: string | null) => classifyPresentUse({ propertyType, presentUse });

  it.each(["Single Family(Res Use/Zone)", "Single Family(C/I Zone)", "Townhouse Plat", "Duplex", "Triplex", "4-Plex", "Historic Prop(Residence)", "Mobile Home"])("sells for %s", (d) => {
    expect(withPresentUse(sellable, use("R", d))).toEqual(sellable);
  });

  it.each([
    ["K", "Condominium(Residential)", /condominium/],
    ["K", "Condominium(Mixed Use)", /condominium/],
    ["C", "Single Family(C/I Use)", /House in commercial use/],
    ["C", "Medical/Dental Office", /Medical\/Dental Office/],
    ["C", "Apartment", /Apartment/],
    ["R", "Vacant(Single-family)", /Vacant/],
    [null, null, /no present use/],
  ])("refuses %s %s, saying why, without charging", (type, description, why) => {
    const e = withPresentUse(sellable, use(type, description));
    expect(e).toMatchObject({ eligible: false, code: "PROPERTY_USE_NOT_SUPPORTED", retryable: false });
    if (!e.eligible) {
      expect(e.message).toMatch(why);
      expect(e.message).toMatch(/Nothing was charged/);
    }
  });

  it("a record that cannot be read just now refuses for the moment and can be retried", () => {
    expect(withPresentUse(sellable, undefined)).toMatchObject({ eligible: false, code: "PROPERTY_USE_UNAVAILABLE", retryable: true });
  });

  it("a zoning refusal is kept as it is", () => {
    const zoning = { eligible: false as const, code: "ZONE_NOT_YET_SUPPORTED" as const, message: "zone", zoneLabels: ["IG1"], missingClaims: [], retryable: false };
    expect(withPresentUse(zoning, use("R", "Duplex"))).toBe(zoning);
  });
});

describe("county present-use records (review round 2)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const serve = (features: { PROPTYPE: string | null; PREUSE_DESC: string | null }[]) => vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, statusText: "OK", json: async () => ({ features: features.map((attributes) => ({ attributes })) }) })));

  it("padding and spacing in the county's description never decide eligibility", () => {
    for (const label of ["Duplex", "Duplex   ", " Duplex", "Single Family(Res Use/Zone)                       "]) expect(classifyPresentUse({ propertyType: "R", presentUse: label }).kind, label).toBe("HOME");
    expect(classifyPresentUse({ propertyType: "R", presentUse: "Single  Family(Res Use/Zone)" }).kind).toBe("HOME");
    // ...but a different description is not rescued by normalizing.
    expect(classifyPresentUse({ propertyType: "R", presentUse: "Single Family(C/I Use)" }).kind).toBe("OTHER");
  });

  it("one record, or several that agree, are read; the order they arrive in does not matter", async () => {
    serve([{ PROPTYPE: "R", PREUSE_DESC: "Duplex" }]);
    expect(await fetchPresentUse("1")).toEqual({ propertyType: "R", presentUse: "Duplex" });
    serve([{ PROPTYPE: "R", PREUSE_DESC: "Duplex  " }, { PROPTYPE: "R", PREUSE_DESC: "Duplex" }]);
    expect(await fetchPresentUse("1")).toEqual({ propertyType: "R", presentUse: "Duplex" });
  });

  it("records that differ only in internal spacing agree (an in-scope home is not refused for whitespace), while a genuinely different record still conflicts", async () => {
    serve([{ PROPTYPE: "R", PREUSE_DESC: "Single Family(Res Use/Zone)" }, { PROPTYPE: "R", PREUSE_DESC: "Single  Family(Res Use/Zone)" }]);
    expect(await fetchPresentUse("1")).toEqual({ propertyType: "R", presentUse: "Single Family(Res Use/Zone)" });
    serve([{ PROPTYPE: "R", PREUSE_DESC: "Single Family(Res Use/Zone)" }, { PROPTYPE: "R", PREUSE_DESC: "Duplex" }]);
    await expect(fetchPresentUse("1")).rejects.toThrow(/conflicting property records/);
  });

  it("conflicting records are a failure to read, never decided by which comes first", async () => {
    for (const order of [[null, "Duplex"], ["Duplex", null]]) {
      serve(order.map((d) => ({ PROPTYPE: "R", PREUSE_DESC: d })));
      await expect(fetchPresentUse("1")).rejects.toThrow(/conflicting property records/);
    }
  });

  it("no record is 'not recorded', which the gate refuses with the reason", async () => {
    serve([]);
    await expect(fetchPresentUse("1")).rejects.toThrow(/no property record/);
  });
});
