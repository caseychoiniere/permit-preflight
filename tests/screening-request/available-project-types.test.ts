import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "../../app/api/screening-requests/available-project-types/route.js";
import { checkAduCheckoutEligibility, checkGarageCheckoutEligibility, checkPropertyPotentialCheckoutEligibility, isAduScreeningCoverageReady, isPropertyPotentialCoverageReady } from "../../src/screening-request/authorization.js";

describe("GET /api/screening-requests/available-project-types (public availability)", () => {
  it("advertises shed, garage, fence, deck and adu; the garage checkout gate is open (real garage rules ACTIVE since 2026-10-08)", async () => {
    const body = (await (await GET()).json()) as { availableProjectTypes: string[] };
    // Outside production the whole-property report is advertised too (see the gate tests below).
    expect(body.availableProjectTypes).toEqual(["shed", "garage", "fence", "deck", "adu", "property-potential"]);
    expect(checkGarageCheckoutEligibility({ projectType: "garage" }).ready).toBe(true);
  });
});

describe("ADU availability (Unit 11): public once the founder activated the rules (2026-10-08)", () => {
  it("is advertised and checkout is allowed for ADU requests; other types are unaffected", async () => {
    expect(isAduScreeningCoverageReady()).toBe(true);
    const body = (await (await GET()).json()) as { availableProjectTypes: string[] };
    expect(body.availableProjectTypes).toEqual(["shed", "garage", "fence", "deck", "adu", "property-potential"]);
    expect(checkAduCheckoutEligibility({ projectType: "adu" }).ready).toBe(true);
    expect(checkAduCheckoutEligibility({ projectType: "shed" }).ready).toBe(true);
  });
});

describe("whole-property report availability: off in production until the founder turns it on", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("in production it is neither advertised nor purchasable, and the other project types are unaffected", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PROPERTY_POTENTIAL_ENABLED", "");
    expect(isPropertyPotentialCoverageReady()).toBe(false);
    const body = (await (await GET()).json()) as { availableProjectTypes: string[] };
    expect(body.availableProjectTypes).toEqual(["shed", "garage", "fence", "deck", "adu"]);
    expect(checkPropertyPotentialCheckoutEligibility({ projectType: "property-potential" })).toEqual({ ready: false, reason: "The whole-property report is not yet available for purchase." });
    expect(checkPropertyPotentialCheckoutEligibility({ projectType: "adu" }).ready).toBe(true);
    expect(checkPropertyPotentialCheckoutEligibility({ projectType: null }).ready).toBe(true);
  });
  it("PROPERTY_POTENTIAL_ENABLED=1 turns it on in production with no code change", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PROPERTY_POTENTIAL_ENABLED", "1");
    expect(isPropertyPotentialCoverageReady()).toBe(true);
    const body = (await (await GET()).json()) as { availableProjectTypes: string[] };
    expect(body.availableProjectTypes).toContain("property-potential");
    expect(checkPropertyPotentialCheckoutEligibility({ projectType: "property-potential" }).ready).toBe(true);
  });
  it("any other value does not turn it on in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    for (const v of ["0", "true", "yes", " 1"]) {
      vi.stubEnv("PROPERTY_POTENTIAL_ENABLED", v);
      expect(isPropertyPotentialCoverageReady(), v).toBe(false);
    }
  });
});
