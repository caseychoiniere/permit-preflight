/**
 * Frequent transit service area from SDCI's walkshed layer (network mocked): wholly inside is "in", no overlap is "not in", partly inside is undetermined, and
 * nothing that fails - a refused request, a login demand, an emptied layer - is ever read as "not in".
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/property-intelligence/king-county-parcel-geometry.js", async (original) => ({
  ...(await original<object>()),
  fetchParcelBoundaryPolygon: vi.fn(async () => ({ points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 100 }, { x: 0, y: 100 }] })),
}));
const { createSeattleFrequentTransitRetriever } = await import("../../src/property-intelligence/seattle-zoning.js");

const retrieve = () => createSeattleFrequentTransitRetriever().retrieve({ parcelId: "1" } as never);
/** Answers by what was asked: the lot intersecting, the lot within, or the whole filtered layer. */
function serve(counts: { intersects: number; within: number; layer: number }) {
  const bodies: URLSearchParams[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) => {
    const body = new URLSearchParams(init.body);
    bodies.push(body);
    const rel = body.get("spatialRel");
    const count = rel === "esriSpatialRelIntersects" ? counts.intersects : rel === "esriSpatialRelWithin" ? counts.within : counts.layer;
    return { ok: true, status: 200, statusText: "OK", json: async () => ({ count }) };
  }));
  return bodies;
}

describe("frequent transit service area", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("wholly inside: in; asked of the City's own view filter, in the parcel's coordinate system", async () => {
    const bodies = serve({ intersects: 2, within: 1, layer: 2 });
    expect(await retrieve()).toEqual({ inFrequentTransitServiceArea: true });
    for (const b of bodies) expect(b.get("where")).toBe("TRANSITSTOPTYPE = 'Frequent'");
    expect(bodies[0]!.get("inSR")).toBe("2926");
  });

  it("no overlap while the layer has polygons: not in", async () => {
    serve({ intersects: 0, within: 0, layer: 2 });
    expect(await retrieve()).toEqual({ inFrequentTransitServiceArea: false });
  });

  it("partly inside: undetermined, with no yes or no", async () => {
    serve({ intersects: 1, within: 0, layer: 2 });
    const value = await retrieve();
    expect(value).toEqual({ partlyInside: true });
    expect(value.inFrequentTransitServiceArea).toBeUndefined();
  });

  it("an emptied or renamed layer is a source failure, never 'not in'", async () => {
    serve({ intersects: 0, within: 0, layer: 0 });
    await expect(retrieve()).rejects.toThrow(/refusing to read that as "not in the area"/);
  });

  it.each([
    ["a login demand", { ok: true, status: 200, statusText: "OK", json: async () => ({ error: { code: 499, message: "Token Required" } }) }, /shape validation/],
    ["a server error", { ok: false, status: 500, statusText: "ERR", json: async () => ({}) }, /request failed/],
  ])("%s fails the lookup", async (_name, response, message) => {
    vi.stubGlobal("fetch", vi.fn(async () => response));
    await expect(retrieve()).rejects.toThrow(message);
  });
});
