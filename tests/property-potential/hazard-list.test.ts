import { describe, expect, it } from "vitest";
import { EXPECTED_HAZARD_TYPES } from "../../src/spatial-analysis/eca.js";
import { QUERIED_HAZARD_TYPES } from "../../src/property-intelligence/seattle-eca.js";

describe("the hazards a complete lookup answers for", () => {
  it("the assessor's expected list is exactly what the retriever queries", () => {
    expect([...EXPECTED_HAZARD_TYPES]).toEqual(QUERIED_HAZARD_TYPES);
  });
});
