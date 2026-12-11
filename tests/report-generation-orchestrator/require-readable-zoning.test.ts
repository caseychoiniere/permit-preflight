import { describe, expect, it } from "vitest";
import { requireReadableZoning } from "../../src/report-generation-orchestrator/pipeline.js";
import { AvailabilityState } from "../../src/property-intelligence/types.js";
import { ZoneFamily } from "../../src/zoning/designation.js";
import type { ZoningContext } from "../../src/zoning/context.js";

const zone = (family: string, fraction: number) => ({ designation: { raw: family, family }, fraction }) as never;
const ctx = (lotZones: unknown[], available = true) => ({ available, lotZones, overlays: {} }) as unknown as ZoningContext;
const property = (boundary: AvailabilityState) => ({ facts: [{ factType: "parcel-geometry-available", availabilityState: boundary }] }) as never;

describe("requireReadableZoning - the approved fail-and-refund guard", () => {
  const ok = property(AvailabilityState.AVAILABLE);
  it("passes a fully readable zone, and a readable split", () => {
    expect(() => requireReadableZoning(ctx([zone(ZoneFamily.NR, 1)]), ok, "fence")).not.toThrow();
    expect(() => requireReadableZoning(ctx([zone(ZoneFamily.NR, 0.6), zone(ZoneFamily.LR, 0.4)]), ok, "fence")).not.toThrow();
  });
  it.each([
    ["zoning unavailable", ctx([], false)],
    ["no designation at all", ctx([])],
    ["every designation unrecognized", ctx([zone(ZoneFamily.UNKNOWN, 1)])],
    ["a recognized zone on only 40% of the property, the rest missing", ctx([zone(ZoneFamily.NR, 0.4)])],
    ["40% recognized and 60% unrecognized", ctx([zone(ZoneFamily.NR, 0.4), zone(ZoneFamily.UNKNOWN, 0.6)])],
  ])("fails when %s", (_n, c) => {
    expect(() => requireReadableZoning(c, ok, "ADU")).toThrow(/almost nothing could be screened/);
  });
  it("fails when the parcel boundary was not read", () => {
    expect(() => requireReadableZoning(ctx([zone(ZoneFamily.NR, 1)]), property(AvailabilityState.UNAVAILABLE), "deck")).toThrow(/parcel boundary/);
  });
});
