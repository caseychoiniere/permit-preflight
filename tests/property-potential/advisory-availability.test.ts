/**
 * The zoning advisory serves every live project screening. With the whole-property report off (production, flag unset) it must not read the county record or
 * mention that report: the configure page shows the first refusal it is given.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchPresentUse = vi.fn(async () => ({ propertyType: "K", presentUse: "Condominium(Residential)" }));
vi.mock("../../src/property-intelligence/king-county-present-use.js", () => ({ fetchPresentUse, createKingCountyPresentUseRetriever: vi.fn() }));
vi.mock("../../src/property-intelligence/king-county-parcel-geometry.js", async (original) => ({ ...(await original<object>()), fetchParcelBoundaryPolygon: vi.fn(async () => ({ points: [] })) }));
vi.mock("../../src/property-intelligence/seattle-zoning.js", async (original) => ({
  ...(await original<object>()),
  queryZoningForPolygon: vi.fn(async () => ({ zones: [{ zoning: "NR", baseZone: "NR", shorelineDistrict: false, historicDistrict: false, fractionOfParcel: 1 }], sampledPointCount: 1, coveredFraction: 1 })),
}));
vi.mock("../../src/regulatory-rule-governance/repository.js", async () => {
  const { readFileSync } = await import("node:fs");
  const rules = (JSON.parse(readFileSync(new URL("../fixtures/active-rules-snapshot.json", import.meta.url), "utf8")) as { rules: Array<Record<string, unknown>> }).rules.map((r) => ({ ...r, lifecycleState: "ACTIVE", caveats: [], testCases: [], verificationHistory: [] }));
  return { listActiveRulesForProject: vi.fn(async (_db: unknown, type: string) => rules.filter((r) => (r as unknown as { applicableProjectType: string }).applicableProjectType === type)) };
});
vi.mock("../../src/db/client.js", () => ({ getDb: () => ({}) }));
vi.mock("../../src/analytics/events.js", async (original) => ({ ...(await original<object>()), recordProductEvent: vi.fn(async () => {}) }));

const { GET } = await import("../../app/api/parcels/[pin]/zoning-eligibility/route.js");
const advisory = async () => (await (await GET(new Request("http://localhost/x"), { params: Promise.resolve({ pin: "1" }) })).json()) as { byProjectType: Record<string, { eligible: boolean; message?: string }> };

describe("zoning advisory and the whole-property report", () => {
  beforeEach(() => fetchPresentUse.mockClear());
  afterEach(() => vi.unstubAllEnvs());

  it("off in production: no county read, no entry and no wording about the report", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PROPERTY_POTENTIAL_ENABLED", "");
    const body = await advisory();
    expect(Object.keys(body.byProjectType).sort()).toEqual(["adu", "deck", "fence", "garage", "shed"]);
    expect(JSON.stringify(body)).not.toMatch(/whole-property|condominium/i);
    expect(fetchPresentUse).not.toHaveBeenCalled();
  });

  it("offered: the county record is read and decides the report's entry, not the project screenings'", async () => {
    const body = await advisory();
    expect(fetchPresentUse).toHaveBeenCalledTimes(1);
    expect(body.byProjectType["property-potential"]).toMatchObject({ eligible: false });
    expect(body.byProjectType["property-potential"]!.message).toMatch(/condominium/);
    expect(body.byProjectType["shed"]!.eligible).toBe(true);
  });
});
