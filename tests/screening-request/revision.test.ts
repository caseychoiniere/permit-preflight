import { describe, expect, it } from "vitest";
import { canonicalJson, configurationRevision } from "../../src/screening-request/revision.js";

const snap = { workflowType: "EXISTING_PROPERTY", confirmedParcelId: "123", projectType: "fence", projectDetails: { heightFt: 6, locations: ["FRONT_SETBACK"] } };
const terms = { priceCents: 999, currency: "usd" };

describe("configuration revision", () => {
  it("is deterministic and independent of key order", () => {
    const reordered = { projectDetails: { locations: ["FRONT_SETBACK"], heightFt: 6 }, projectType: "fence", confirmedParcelId: "123", workflowType: "EXISTING_PROPERTY" };
    expect(configurationRevision(snap, terms)).toBe(configurationRevision(reordered, terms));
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
  });
  it("changes with any configuration change, and with the purchase terms (price or currency), but not currency case", () => {
    const base = configurationRevision(snap, terms);
    expect(configurationRevision({ ...snap, projectDetails: { heightFt: 7, locations: ["FRONT_SETBACK"] } }, terms)).not.toBe(base);
    expect(configurationRevision({ ...snap, confirmedParcelId: "124" }, terms)).not.toBe(base);
    expect(configurationRevision(snap, { priceCents: 1099, currency: "usd" })).not.toBe(base);
    expect(configurationRevision(snap, { priceCents: 999, currency: "eur" })).not.toBe(base);
    expect(configurationRevision(snap, { priceCents: 999, currency: "USD" })).toBe(base);
  });
  it("an absent optional field and an explicit undefined agree", () => {
    expect(configurationRevision({ ...snap, extra: undefined }, terms)).toBe(configurationRevision(snap, terms));
  });
});
