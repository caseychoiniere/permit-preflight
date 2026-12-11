/**
 * Deterministic reproduction, independent of any live service, of the condition the live dependency-failure matrix exercises for a shed when Seattle's building outlines cannot be read:
 * the lot-coverage block must not vanish. It also pins down what the matrix's observed intermittent failure CAN and CANNOT have been (see aidlc-docs/operations/dependency-failure-test-investigation.md):
 * with the complete ACTIVE shed rule set and no coverage facts the disclosure is always produced; it is absent only when the ACTIVE coverage rule set is incomplete, which is then reported as an
 * uncovered constraint - never silence about both.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { evaluateProject } from "../../src/regulatory-rules-engine/evaluate.js";
import type { ProjectDetails } from "../../src/regulatory-rules-engine/types.js";
import type { RegulatoryRule } from "../../src/regulatory-rule-governance/types.js";
import { singleZoneContext } from "../../src/zoning/context.js";
import type { PropertyContext } from "../../src/property-intelligence/types.js";

const SNAPSHOT = (JSON.parse(readFileSync(new URL("../fixtures/active-rules-snapshot.json", import.meta.url), "utf8")) as { rules: Array<Record<string, unknown>> }).rules.map(
  (r) => ({ ...r, lifecycleState: "ACTIVE", caveats: [], testCases: [], verificationHistory: [], isTestOnlyFixture: true }) as unknown as RegulatoryRule
);
const SHED_RULES = SNAPSHOT.filter((r) => (r as unknown as { applicableProjectType: string }).applicableProjectType === "shed");
const shed = { projectType: "shed", widthFt: 8, depthFt: 10, heightFt: 8, alleyAdjacent: false } as ProjectDetails;
const run = (rules: RegulatoryRule[]) =>
  evaluateProject({ project: shed, candidateActiveRules: rules, candidateActiveInferencePolicies: [], propertyContext: { parcelId: "1", facts: [] } as unknown as PropertyContext, ecaFindings: [], zoningContext: singleZoneContext("NR") });
const COVERAGE_PHRASE = /Lot coverage could not be estimated for this shed/;

describe("shed lot coverage when the existing buildings could not be read", () => {
  it("the snapshot really carries the shed lot-coverage rule types (the test is not vacuous)", () => {
    const types = SHED_RULES.map((r) => (r.ruleSpecification as { ruleType: string }).ruleType);
    expect(types.filter((t) => t.startsWith("SHED_LOT_COVERAGE")).length).toBeGreaterThan(0);
  });

  it("with the complete ACTIVE rule set and no coverage facts, the disclosure is produced - every time", () => {
    for (let i = 0; i < 20; i++) expect(run(SHED_RULES).findings.some((f) => COVERAGE_PHRASE.test(f.explanationBasis))).toBe(true);
  });

  it("with the ACTIVE coverage rule set incomplete (a row missing), there is no lot-coverage finding and the report says the constraint is uncovered instead - a rule-set condition, not an outlines condition", () => {
    const coverageRows = SHED_RULES.filter((r) => (r.ruleSpecification as { ruleType: string }).ruleType.startsWith("SHED_LOT_COVERAGE"));
    const without = SHED_RULES.filter((r) => r.id !== coverageRows[0]!.id);
    const out = run(without);
    expect(out.findings.some((f) => COVERAGE_PHRASE.test(f.explanationBasis))).toBe(false);
    expect(out.uncoveredConstraintTypes.join(" ")).toMatch(/coverage/i);
  });
});
