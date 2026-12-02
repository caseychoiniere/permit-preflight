export function reviewInput() {
  return {
    gateId: "SRE-GARAGE-1:functional-design:v1",
    stage: "FUNCTIONAL_DESIGN",
    gateType: "DESIGN_APPROVAL",
    unitId: "SRE-GARAGE-1",
    question: "Is this functional design sufficient to proceed?",
    claudeRecommendation: "Continue to Code Generation.",
    alternatives: [],
    artifactPaths: ["aidlc-docs/sample.md"],
    changedFiles: [],
    acceptanceCriteria: ["Garage lot coverage includes existing structures"],
    testSummary: null,
    evidenceSummary: null,
    priorDecisionIds: [],
    riskFlags: {
      productScope: false,
      regulatoryInterpretation: false,
      pricingOrMonetization: false,
      legalPosture: false,
      destructiveDataChange: false,
      securitySensitive: false,
      materialCostChange: false,
    },
  };
}
