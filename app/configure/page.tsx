"use client";

/**
 * ProjectConfigurationFlow (PC-1, PC-2, Workflow 1/2). A linear, revisitable wizard: address ->
 * project type -> dimensions -> map placement + lot-line roles -> summary -> checkout.
 * The final step (Unit 2B, BR-U2B-9) redirects to a real Stripe Checkout Session via
 * POST /api/checkout - report generation is authorized exclusively by a verified payment webhook,
 * never by this page directly. (INTERNAL_PROTOTYPE triggering still exists, but only as a
 * server-only CLI script - scripts/generate-prototype-report.ts - never reachable from the UI.)
 *
 * Unit 4 (Detached Garages): the full garage TYPE/DETAILS/PLACEMENT/SUMMARY path is implemented
 * and remains fully representable/testable (business-rules.md BR-U4-1's intake/evaluation
 * support), but the TYPE step's PUBLIC advertisement of GARAGE is itself gated by Garage
 * Screening Coverage Readiness (BR-U4-9, corrected per founder review 2026-08-27) - BR-U4-9 gates
 * BOTH public advertisement AND checkout, not checkout alone. This client component fetches the
 * available-types list from GET /api/screening-requests/available-project-types (a tiny
 * server-safe boundary - this file must never import screening-request/authorization.js directly,
 * a server-only module) rather than hardcoding or assuming the list. Server-side, the checkout gate
 * (checkGarageCheckoutEligibility) remains an independent, authoritative defense even if a caller
 * bypasses this list and creates a GARAGE ScreeningRequest directly via the API.
 */

import { useEffect, useRef, useState } from "react";
import { ButtonSpinner, LookupLoading } from "../components/LookupLoading.js";
import type { LookupStage } from "../components/loading-copy.js";
import { LOOKUP_ERROR_COPY, interpretBoundaryResponse, interpretResolveResponse, type BoundaryOutcome, type ResolveOutcome } from "./lookup-helpers.js";
import { ParcelPlacementMap, type PlacementSelection, type LotLineSelection, type ExistingStructureDisplay, type DwellingSelection } from "../components/ParcelPlacementMap.js";
import { checkPlacementCompleteness, isFootprintInsideParcel, toPersistedLotLineRoleAssignment } from "../components/parcel-placement-helpers.js";
import type { GeographicPoint, Polygon } from "../../src/spatial-analysis/types.js";
import { DistanceInputMode, FoundationType, LotLineRoleStatus, MultipleFrontageAnswer, ProjectType, ShedAttachment, ShedIntendedUse } from "../../src/screening-request/types.js";
import { evaluateAttachment, evaluateFoundationExemption, evaluateRoofArea, foundationStfiDisqualification } from "../../src/regulatory-rules-engine/evaluate.js";
import type { ShedProjectDetails } from "../../src/regulatory-rules-engine/types.js";
import { ParcelResolutionStatus, type CandidateParcel, type ClarificationReason } from "../../src/parcel-resolution/types.js";
import { confirmCandidate } from "../../src/parcel-resolution/resolve.js";
import { Card } from "../components/ui/Card.js";
import { Button } from "../components/ui/Button.js";
import { SampleReportPreview } from "../components/SampleReportPreview.js";
import { ReviewPlacementMap } from "../components/ReviewPlacementMap.js";
import { FenceDetailsForm } from "./FenceDetailsForm.js";
import { DeckDetailsForm } from "./DeckDetailsForm.js";
import { AduDetailsForm, type AduDeclaredDetails } from "./AduDetailsForm.js";
import { AduAttachedDetailsForm, type AduAttachedDeclaredDetails } from "./AduAttachedDetailsForm.js";
import { AduConversionDetailsForm, type AduConversionDeclaredDetails } from "./AduConversionDetailsForm.js";
import { describeAduDeclaredInputs } from "../../src/regulatory-rules-engine/evaluate-adu.js";
import { describeDeckDeclaredInputs } from "../../src/regulatory-rules-engine/evaluate-deck.js";
import { describeFenceDeclaredInputs } from "../../src/regulatory-rules-engine/evaluate-fence.js";
import type { DeckProjectConfiguration, FenceProjectConfiguration } from "../../src/screening-request/types.js";

type Step = "ADDRESS" | "TYPE" | "DETAILS" | "PLACEMENT" | "SUMMARY";
type SelectedProjectType = typeof ProjectType.SHED | typeof ProjectType.GARAGE | typeof ProjectType.FENCE | typeof ProjectType.DECK | typeof ProjectType.ADU | typeof ProjectType.PROPERTY_POTENTIAL | null;
/** undefined = not answered (never coerced to a concrete value); tri-state matches
 * frontend-components.md's explicit 3-choice contract for both garage-only fields. */
type TriState = boolean | undefined;

const STEPS: { key: Step; label: string }[] = [
  { key: "ADDRESS", label: "Address" },
  { key: "TYPE", label: "Project type" },
  { key: "DETAILS", label: "Details" },
  { key: "PLACEMENT", label: "Placement" },
  { key: "SUMMARY", label: "Review" },
];

/** Purely visual step tracker - reads `step` only, never drives navigation or validation. */
function StepTracker({ step, steps = STEPS }: { step: Step; steps?: { key: Step; label: string }[] }) {
  const currentIndex = steps.findIndex((s) => s.key === step);
  return (
    <ol className="mb-8 flex w-full items-center gap-2 text-xs font-medium text-slate-400 sm:text-sm">
      {steps.map((s, i) => (
        // Every step but the last grows to fill its share of the row (with its connector), so the tracker spans the full card width at any number of steps.
        <li key={s.key} className={i < steps.length - 1 ? "flex flex-1 items-center gap-2" : "flex items-center"}>
          <span
            className={
              i < currentIndex
                ? "flex items-center gap-1.5 text-emerald-600"
                : i === currentIndex
                  ? "flex items-center gap-1.5 text-indigo-600"
                  : "flex items-center gap-1.5 text-slate-400"
            }
          >
            <span
              className={
                i < currentIndex
                  ? "flex h-5 w-5 items-center justify-center rounded-full bg-emerald-100 text-[10px]"
                  : i === currentIndex
                    ? "flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[10px] text-white"
                    : "flex h-5 w-5 items-center justify-center rounded-full bg-slate-100 text-[10px]"
              }
            >
              {i + 1}
            </span>
            <span className="hidden sm:inline">{s.label}</span>
          </span>
          {i < steps.length - 1 && <span className="h-px min-w-3 flex-1 bg-slate-200" aria-hidden="true" />}
        </li>
      ))}
    </ol>
  );
}

export default function ConfigurePage() {
  const [step, setStep] = useState<Step>("ADDRESS");
  const [address, setAddress] = useState("");
  const [addressError, setAddressError] = useState<string | null>(null);
  // Product-correctness amendment (2026-08-27) - "fail closed on claims, not on completion."
  // CLARIFICATION_REQUIRED with 1+ real candidates is no longer a dead end: the user explicitly
  // confirms which parcel to evaluate rather than the flow requiring algorithmic corroboration to
  // proceed. See aidlc-docs/decisions/2026-08-27-fail-closed-on-claims-not-completion-correction.md.
  const [pendingClarification, setPendingClarification] = useState<{ candidates: CandidateParcel[]; reason: ClarificationReason } | null>(null);
  const [parcelId, setParcelId] = useState<string | null>(null);
  const [boundaryPolygon, setBoundaryPolygon] = useState<Polygon | null>(null);
  const [boundaryPolygonWgs84, setBoundaryPolygonWgs84] = useState<GeographicPoint[] | null>(null);
  const [qualityCaveat, setQualityCaveat] = useState<string | null>(null);
  // Building intelligence v1 - fetched alongside the parcel boundary (same request); best-effort,
  // never blocks the flow if it comes back empty or the server-side fetch failed.
  const [existingStructures, setExistingStructures] = useState<ExistingStructureDisplay[]>([]);
  const [dwellingSelection, setDwellingSelection] = useState<DwellingSelection | null>(null);

  // Unit 4 (BR-U4-9, corrected) - which project types the TYPE step may publicly offer. Fetched
  // from the server rather than assumed; defaults to shed-only until the fetch resolves, matching
  // PC-1's "absent means absent" (never a disabled/"coming soon" garage button while unknown).
  const [availableProjectTypes, setAvailableProjectTypes] = useState<string[]>([ProjectType.SHED]);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/screening-requests/available-project-types")
      .then((res) => res.json())
      .then((result) => {
        if (!cancelled && Array.isArray(result.availableProjectTypes)) setAvailableProjectTypes(result.availableProjectTypes);
      })
      .catch(() => {
        /* leave the shed-only default in place - fail closed, never assume garage is available */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Citywide zoning coverage - the early, lot-level advisory for the TYPE step: the zone Seattle's data shows and which project types Permit Preflight can
  // screen for it. Advisory only; the authoritative per-property purchase gate runs at checkout. Unknown (not yet fetched, or the fetch failed) never blocks.
  // The parcel lookup in flight (address -> parcel, then the parcel's boundary and nearby buildings). Null when idle; blocks a duplicate submission.
  const [lookupStage, setLookupStage] = useState<LookupStage | null>(null);
  // The early zoning advisory is optional: when it cannot be read the "Checking zoning…" line is dropped (checkout still enforces the per-property gate).
  const [zoningCheckFailed, setZoningCheckFailed] = useState(false);
  const [zoningAdvisory, setZoningAdvisory] = useState<{ zoneLabels: string[]; byProjectType: Record<string, { eligible: boolean; message?: string }> } | null>(null);
  const [screeningRequestId, setScreeningRequestId] = useState<string | null>(null);
  /** The revision of the configuration this page last saved and showed (returned by the server; checkout echoes it back so a stale tab can never buy a newer configuration). */
  const [reviewedRevision, setReviewedRevision] = useState<string | null>(null);
  const [projectType, setProjectType] = useState<SelectedProjectType>(null);
  // Chapter 23.47A has no separation between a garage and a principal structure, so a lot zoned only Neighborhood Commercial or Commercial is not asked about the main house or a driveway for a garage.
  const commercialOnlyLot = zoningAdvisory !== null && zoningAdvisory.zoneLabels.length > 0 && zoningAdvisory.zoneLabels.every((z) => /^(NC[123]|C[12])/.test(z));
  const garageAsksAboutHouse = projectType === ProjectType.GARAGE && !commercialOnlyLot;
  const [dimensions, setDimensions] = useState({ widthFt: 8, depthFt: 10, heightFt: 8, alleyAdjacent: false });
  // Garage-only intake facts (domain-entities.md's GarageProjectConfiguration). Never defaulted -
  // `undefined` means "not answered," an explicit `0`/`false` means a deliberate assertion
  // (business-rules.md BR-U4-3 / L6's required-facts note).
  const [existingStructuresChoice, setExistingStructuresChoice] = useState<"UNANSWERED" | "ENTER" | "ZERO">("UNANSWERED");
  const [existingStructuresValue, setExistingStructuresValue] = useState(0);
  const existingStructuresFootprintSqFt = existingStructuresChoice === "ENTER" ? existingStructuresValue : existingStructuresChoice === "ZERO" ? 0 : undefined;
  const [stackedDwellingUnits, setStackedDwellingUnits] = useState<TriState>(undefined);
  // Garage separation (SMC 23.44.100.A, 23.45.519.A): does a driveway or parking aisle lie between the garage and the main house? undefined = not answered or not sure.
  const [drivewayOrAisleBetween, setDrivewayOrAisleBetween] = useState<TriState>(undefined);
  // Unit 6B Capability B - shed permit-requirement intake (domain-entities.md §2, frontend-
  // components.md §1). Always-asked: foundationType/attachment/intendedUse. Progressive:
  // roofOverhang/structuralSpanInfo/utilityIntent - undefined means "not answered," never coerced,
  // matching every existing shed-intake field's convention above.
  const [shedPermitIntake, setShedPermitIntake] = useState<{
    foundationType?: FoundationType;
    attachment?: ShedAttachment;
    intendedUse?: ShedIntendedUse;
    roofOverhangExtendsBeyondWalls?: boolean;
    roofOverhangApproxIn?: number;
    structuralSpanFt?: number;
    usesManufacturedTruss?: boolean;
    utilityElectrical: boolean;
    utilityPlumbing: boolean;
    utilityMechanical: boolean;
  }>({ utilityElectrical: false, utilityPlumbing: false, utilityMechanical: false });
  // Unit 7 - the validated fence declaration (a fence has no placement step).
  const [fenceConfig, setFenceConfig] = useState<FenceProjectConfiguration | null>(null);
  // Unit 8 - the validated deck declaration (also no placement step).
  const [deckConfig, setDeckConfig] = useState<DeckProjectConfiguration | null>(null);
  // Unit 11 - the declared ADU details; the map step adds placement, lot-line roles and the dwelling selection.
  const [aduDetails, setAduDetails] = useState<AduDeclaredDetails | null>(null);
  // Unit 11 Slice 4 - converting an existing building: its declared details, and which mapped building was chosen.
  const [aduMode, setAduMode] = useState<"NEW" | "CONVERSION" | "ATTACHED">("NEW");
  const [aduAttached, setAduAttached] = useState<AduAttachedDeclaredDetails | null>(null);
  const [aduConversion, setAduConversion] = useState<AduConversionDeclaredDetails | null>(null);
  const [convertedOutlineId, setConvertedOutlineId] = useState<string | null>(null);
  const isConversion = projectType === ProjectType.ADU && aduMode === "CONVERSION";
  const isAttached = projectType === ProjectType.ADU && aduMode === "ATTACHED";
  const [placement, setPlacement] = useState<PlacementSelection | null>(null);
  const [lotLineSelection, setLotLineSelection] = useState<LotLineSelection | null>(null);
  const [serverErrors, setServerErrors] = useState<string[]>([]);
  const [settingUpPotential, setSettingUpPotential] = useState(false);
  const [authorizedMessage, setAuthorizedMessage] = useState<string | null>(null);

  /** Placement-step UX pass (2026-08-30) - a real customer previously purchased a report without
   * ever confirming the dwelling, because "Next: review" was gated on `placement` alone. This is
   * the single source of truth both the Next button's disabled state and the "Before continuing:"
   * checklist read from, so they can never disagree. `lotLineSelection !== null` already means the
   * front/rear picking process reached a definite outcome (ASSIGNED or the equally-legitimate
   * INSUFFICIENT - see checkPlacementCompleteness's own doc comment for why INSUFFICIENT must
   * still count as "decided," not "blocked"). Shed-only for the dwelling requirement, matching
   * DWELLING_SEPARATION's own scope - the main house is asked about for a shed, a garage and an ADU. */
  const placementCompleteness = checkPlacementCompleteness({
    lotLineDecided: lotLineSelection !== null,
    hasPlacement: isConversion ? convertedOutlineId !== null : placement !== null,
    footprintOutsideParcel: !isConversion && placement !== null && boundaryPolygonWgs84 !== null && !isFootprintInsideParcel(placement.anchor, dimensions.widthFt, dimensions.depthFt, placement.orientationDeg, boundaryPolygonWgs84),
    placementMissingMessage: isConversion ? "Choose the building you would convert" : undefined,
    convertedIsMainHouse: isConversion && convertedOutlineId !== null && dwellingSelection?.status === "SELECTED" && dwellingSelection.outlineId === convertedOutlineId,
    hasBuildingsToAskAbout: (projectType === ProjectType.SHED || garageAsksAboutHouse || projectType === ProjectType.ADU) && existingStructures.length > 0,
    structureNoun: projectType === ProjectType.ADU ? "ADU" : projectType === ProjectType.GARAGE ? "garage" : "shed",
    dwellingAnswered: dwellingSelection !== null,
    // Maintenance correction (2026-09-15, founder direction) - both derive directly from the same
    // lotLineSelection object ParcelPlacementMap already reports upward (it owns the tri-state
    // question's interaction and state, same as it owns front/rear) - no separate page-level state.
    multipleFrontageAnswered: lotLineSelection?.multipleFrontageAnswer !== undefined,
    // Maintenance correction (2026-09-17, founder-directed through-lot fix) - rearAlsoFacesStreet
    // alone (the customer's own rear line also facing a street) is a complete answer too, not just
    // streetFrontageEdgeRefs - see LotLineRoleAssignmentSchema's matching superRefine.
    needsStreetFrontageEdges:
      lotLineSelection?.multipleFrontageAnswer === MultipleFrontageAnswer.YES &&
      (lotLineSelection.streetFrontageEdgeRefs ?? []).length === 0 &&
      lotLineSelection.rearAlsoFacesStreet !== true,
  });

  /** Unit 6B Capability B - progressive-disclosure gating, computed client-side purely to decide
   * which optional questions to show (frontend-components.md §1 / BR-U6B-6/BR-U6B-7). NEVER used
   * for the actual permit evaluation, which stays exclusively server-side (pipeline.ts) reading
   * the real ecaFindings this client cannot see. Reuses the same pure evaluators the server uses
   * (evaluateRoofArea/evaluateFoundationExemption/evaluateAttachment/
   * foundationStfiDisqualification - no I/O, safe in the client bundle) so this gating can never
   * silently drift from the real evaluation logic. */
  const wallFootprintSqFt = dimensions.widthFt * dimensions.depthFt;
  const showRoofOverhangQuestion = wallFootprintSqFt <= 120;
  const shedPermitTrialProject: ShedProjectDetails = {
    projectType: "shed",
    widthFt: dimensions.widthFt,
    depthFt: dimensions.depthFt,
    heightFt: dimensions.heightFt,
    alleyAdjacent: dimensions.alleyAdjacent,
    foundationType: shedPermitIntake.foundationType,
    attachment: shedPermitIntake.attachment,
    intendedUse: shedPermitIntake.intendedUse,
    roofOverhang:
      shedPermitIntake.roofOverhangExtendsBeyondWalls === undefined
        ? undefined
        : { extendsBeyondWalls: shedPermitIntake.roofOverhangExtendsBeyondWalls, approxOverhangIn: shedPermitIntake.roofOverhangApproxIn },
  };
  // BR-U6B-7 step 1/2: only ask about span once a permit is already trending REQUIRED - i.e. at
  // least one client-knowable exemption criterion is a CONFIRMED NOT_MET (never merely unanswered
  // - an unresolved criterion is not itself "trending required"). evaluateUse never produces
  // NOT_MET (BR-U6B-10) so it cannot itself trigger this and is intentionally not checked here.
  // ECA (also part of BR-U6B-7 step 2) cannot be checked client-side - no ECA data exists anywhere
  // during this free intake wizard (only fetched later, server-side, during paid report
  // generation) - a disclosed, harmless-over-ask-only simplification, never an under-ask.
  const permitTrendingRequired = [evaluateRoofArea(shedPermitTrialProject), evaluateFoundationExemption(shedPermitTrialProject), evaluateAttachment(shedPermitTrialProject)].some(
    (r) => r.status === "NOT_MET"
  );
  const foundationAlreadyDisqualifiesStfi = foundationStfiDisqualification(shedPermitIntake.foundationType) === "DISQUALIFIED";
  const showStructuralSpanQuestion = permitTrendingRequired && wallFootprintSqFt <= 750 && !foundationAlreadyDisqualifiesStfi;

  /** Shared by both the algorithmically-CONFIRMED path and the user-confirmation path below -
   * neither is a "more trusted" way to reach the TYPE step; both produce a real, identified
   * parcel, honestly labeled at the resolution layer (identityProvenance). */
  async function proceedWithParcel(parcelId: string) {
    setParcelId(parcelId);
    setLookupStage("LOADING_PARCEL");
    let outcome: BoundaryOutcome;
    try {
      const boundaryRes = await fetch(`/api/parcels/${encodeURIComponent(parcelId)}/boundary`);
      outcome = interpretBoundaryResponse(boundaryRes.ok, await boundaryRes.json().catch(() => null));
    } catch {
      outcome = { kind: "ERROR", message: LOOKUP_ERROR_COPY.BOUNDARY };
    }
    if (outcome.kind === "ERROR") {
      setLookupStage(null);
      setAddressError(outcome.message);
      return;
    }
    const data = outcome.data;
    setBoundaryPolygon(data.boundaryPolygon as unknown as typeof boundaryPolygon);
    setBoundaryPolygonWgs84(data.boundaryPolygonWgs84);
    setQualityCaveat(data.qualityCaveat as typeof qualityCaveat);
    setExistingStructures(data.existingStructures);
    setZoningAdvisory(null);
    setZoningCheckFailed(false);
    setLookupStage(null);
    setStep("TYPE");
    fetch(`/api/parcels/${encodeURIComponent(parcelId)}/zoning-eligibility`)
      .then((res) => (res.ok ? res.json() : null))
      .then((advisory) => {
        if (advisory && advisory.byProjectType) setZoningAdvisory(advisory);
        else setZoningCheckFailed(true);
      })
      .catch(() => {
        /* the advisory is optional; checkout still enforces the per-property gate */
        setZoningCheckFailed(true);
      });
  }

  async function submitAddress() {
    if (lookupStage !== null) return; // a lookup is already running: never start a duplicate
    setAddressError(null);
    setPendingClarification(null);
    if (address.trim() === "") {
      setAddressError(LOOKUP_ERROR_COPY.EMPTY);
      return;
    }
    setLookupStage("RESOLVING");
    let outcome: ResolveOutcome;
    try {
      const res = await fetch("/api/parcels/resolve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) });
      outcome = interpretResolveResponse(res.ok, await res.json().catch(() => null));
    } catch {
      outcome = { kind: "ERROR", message: LOOKUP_ERROR_COPY.UNAVAILABLE };
    }
    if (outcome.kind === "CONFIRMED") {
      await proceedWithParcel(outcome.parcelId); // keeps the loading state through the parcel/boundary load, and clears it
      return;
    }
    setLookupStage(null);
    if (outcome.kind === "CLARIFY") {
      // A real, identifiable candidate (or candidates) exists - ask the user to confirm rather than dead-ending the flow (the founder's own reported 26/26
      // real-address regression).
      setPendingClarification({ candidates: outcome.candidates, reason: outcome.reason });
      return;
    }
    setAddressError(outcome.message);
  }

  function confirmParcelCandidate(chosen: CandidateParcel) {
    if (!pendingClarification) return;
    const result = confirmCandidate(chosen, pendingClarification.candidates);
    setPendingClarification(null);
    if (result.status === ParcelResolutionStatus.CONFIRMED) {
      void proceedWithParcel(result.confirmedParcel.parcelId);
    }
  }

  /** The whole-property report: nothing to enter - create the request, mark it complete (it has no details), and go straight to review. */
  async function selectPropertyPotential(forParcelId: string | null = parcelId) {
    if (settingUpPotential) return; // never create a second request from a double click
    setSettingUpPotential(true);
    try {
      await createPropertyPotentialRequest(forParcelId);
    } finally {
      setSettingUpPotential(false);
    }
  }

  async function createPropertyPotentialRequest(forParcelId: string | null) {
    const created = await fetch("/api/screening-requests", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmedParcelId: forParcelId, projectType: ProjectType.PROPERTY_POTENTIAL }),
    });
    const request = await created.json();
    const validated = await fetch(`/api/screening-requests/${request.id}/project-details`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({}) });
    const validatedBody = await validated.json().catch(() => ({}));
    if (!created.ok || !validated.ok) {
      setServerErrors(["The whole-property report could not be set up just now. Please try again."]);
      return;
    }
    setReviewedRevision(validatedBody.revision ?? null);
    setAduMode("NEW");
    setProjectType(ProjectType.PROPERTY_POTENTIAL);
    setScreeningRequestId(request.id);
    setStep("SUMMARY");
  }

  // A link from a whole-property report ("Screen a specific ADU design on this property") arrives with ?parcel=<pin>&type=<project type>: open the parcel and the chosen project directly.
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current) return;
    const q = new URLSearchParams(window.location.search);
    const pin = q.get("parcel");
    const type = q.get("type");
    if (!pin || !/^\d{6,12}$/.test(pin)) return;
    prefilled.current = true;
    void (async () => {
      await proceedWithParcel(pin);
      const types = [ProjectType.SHED, ProjectType.GARAGE, ProjectType.FENCE, ProjectType.DECK, ProjectType.ADU] as const;
      const chosen = types.find((t) => t === type);
      if (chosen) await selectProjectType(chosen, "NEW", pin);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function selectProjectType(type: typeof ProjectType.SHED | typeof ProjectType.GARAGE | typeof ProjectType.FENCE | typeof ProjectType.DECK | typeof ProjectType.ADU, mode: "NEW" | "CONVERSION" | "ATTACHED" = "NEW", forParcelId: string | null = parcelId) {
    setAduMode(mode);
    const res = await fetch("/api/screening-requests", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmedParcelId: forParcelId, projectType: type }),
    });
    const result = await res.json();
    setProjectType(type);
    setScreeningRequestId(result.id);
    setStep("DETAILS");
  }

  /** Unit 7 - a fence is declared, not placed: validate (server-side too) and go straight to review. */
  async function submitFence(config: FenceProjectConfiguration) {
    if (!screeningRequestId) return;
    setServerErrors([]);
    const res = await fetch(`/api/screening-requests/${screeningRequestId}/project-details`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(config),
    });
    const result = await res.json();
    if (result.revision) setReviewedRevision(result.revision);
    if (result.issues) {
      setServerErrors(result.issues);
      return;
    }
    setFenceConfig(config);
    setStep("SUMMARY");
  }

  /** Unit 8 - a deck is declared, not placed: validate (server-side too) and go straight to review. */
  async function submitDeck(config: DeckProjectConfiguration) {
    if (!screeningRequestId) return;
    setServerErrors([]);
    const res = await fetch(`/api/screening-requests/${screeningRequestId}/project-details`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(config),
    });
    const result = await res.json();
    if (result.revision) setReviewedRevision(result.revision);
    if (result.issues) {
      setServerErrors(result.issues);
      return;
    }
    setDeckConfig(config);
    setStep("SUMMARY");
  }

  /** Unit 11 - the declared ADU details feed the map step's footprint (and are re-sent with the placement). */
  function submitAduDetails(details: AduDeclaredDetails) {
    setServerErrors([]);
    setAduDetails(details);
    setDimensions({ widthFt: details.widthFt, depthFt: details.depthFt, heightFt: details.heightFt, alleyAdjacent: details.alleyAdjacent });
    setStep("PLACEMENT");
  }

  /** Unit 11 Slice 5 - an attached ADU is declared, not placed: validate (server-side too) and go straight to review. */
  async function submitAduAttached(details: AduAttachedDeclaredDetails) {
    if (!screeningRequestId) return;
    setServerErrors([]);
    const res = await fetch(`/api/screening-requests/${screeningRequestId}/project-details`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(details),
    });
    const result = await res.json();
    if (result.revision) setReviewedRevision(result.revision);
    if (result.issues) {
      setServerErrors(result.issues);
      return;
    }
    setAduAttached(details);
    setStep("SUMMARY");
  }

  /** Unit 11 Slice 4 - the declared conversion details; the map step then collects the building, lot lines and main house. */
  function submitAduConversionDetails(details: AduConversionDeclaredDetails) {
    setServerErrors([]);
    setAduConversion(details);
    setStep("PLACEMENT");
  }

  async function submitPlacement() {
    if (isConversion) {
      if (!screeningRequestId || !convertedOutlineId || !lotLineSelection || !aduConversion) return;
      setServerErrors([]);
      const res = await fetch(`/api/screening-requests/${screeningRequestId}/project-details`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...aduConversion,
          convertedStructure: { outlineId: convertedOutlineId, method: "USER_CONFIRMED" },
          lotLineRoleAssignment: { ...toPersistedLotLineRoleAssignment(lotLineSelection), method: "USER_INDICATED" },
          distanceInputMode: DistanceInputMode.MAP_PLACEMENT,
          ...(dwellingSelection ? { primaryDwellingSelection: { ...dwellingSelection, method: "USER_CONFIRMED" } } : {}),
        }),
      });
      const result = await res.json();
      if (result.revision) setReviewedRevision(result.revision);
      if (result.issues) {
        setServerErrors(result.issues);
        return;
      }
      setStep("SUMMARY");
      return;
    }
    if (!screeningRequestId || !placement || !lotLineSelection) return;
    setServerErrors([]);
    const res = await fetch(`/api/screening-requests/${screeningRequestId}/project-details`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...(projectType === ProjectType.ADU && aduDetails ? aduDetails : dimensions),
        ...(projectType === ProjectType.GARAGE ? { existingStructuresFootprintSqFt, stackedDwellingUnits, ...(garageAsksAboutHouse && drivewayOrAisleBetween !== undefined ? { drivewayOrAisleBetween } : {}) } : {}),
        proposedPlacement: placement,
        lotLineRoleAssignment: { ...toPersistedLotLineRoleAssignment(lotLineSelection), method: "USER_INDICATED" },
        distanceInputMode: DistanceInputMode.MAP_PLACEMENT,
        // Building intelligence v1 - shed-only (mirrors distanceToDwellingFt's own shed-only
        // scope). Omitted entirely when the user was never shown a dwelling-confirmation prompt at
        // all (existingStructures was empty) - never fabricated as UNKNOWN in that case; the
        // pipeline's own fresh fetch already resolves "nothing to select" the same way either way.
        ...((projectType === ProjectType.SHED || garageAsksAboutHouse || projectType === ProjectType.ADU) && dwellingSelection ? { primaryDwellingSelection: { ...dwellingSelection, method: "USER_CONFIRMED" } } : {}),
        // Unit 6B Capability B - shed permit-requirement intake. roofOverhang/structuralSpanInfo
        // are only sent when their progressive question was actually shown and answered - `undefined`
        // stays `undefined` (never coerced), matching ShedProjectConfigurationSchema exactly.
        ...(projectType === ProjectType.SHED
          ? {
              foundationType: shedPermitIntake.foundationType,
              attachment: shedPermitIntake.attachment,
              intendedUse: shedPermitIntake.intendedUse,
              ...(shedPermitIntake.roofOverhangExtendsBeyondWalls !== undefined
                ? { roofOverhang: { extendsBeyondWalls: shedPermitIntake.roofOverhangExtendsBeyondWalls, approxOverhangIn: shedPermitIntake.roofOverhangApproxIn } }
                : {}),
              ...(shedPermitIntake.structuralSpanFt !== undefined
                ? { structuralSpanInfo: { structuralSpanFt: shedPermitIntake.structuralSpanFt, usesManufacturedTruss: shedPermitIntake.usesManufacturedTruss } }
                : {}),
              utilityIntent: { electrical: shedPermitIntake.utilityElectrical, plumbing: shedPermitIntake.utilityPlumbing, mechanical: shedPermitIntake.utilityMechanical },
            }
          : {}),
      }),
    });
    const result = await res.json();
    if (result.revision) setReviewedRevision(result.revision);
    if (result.issues) {
      setServerErrors(result.issues);
      return;
    }
    setStep("SUMMARY");
  }

  async function checkout() {
    if (!screeningRequestId) return;
    setAuthorizedMessage(null);
    if (!reviewedRevision) {
      setAuthorizedMessage("This configuration has not been saved for purchase. Please reload this page and review it again before paying.");
      return;
    }
    const res = await fetch("/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ screeningRequestId, reviewedRevision }),
    });
    const result = await res.json();
    if (result.code === "STALE_REVISION") {
      // This tab is out of date: it will not buy anything until the customer has reviewed the current configuration (reload shows it).
      setReviewedRevision(null);
      setAuthorizedMessage(`${result.error} Reload this page to review the current configuration.`);
      return;
    }
    if (result.error) {
      setAuthorizedMessage(result.error);
      return;
    }
    if (result.checkoutUrl) {
      window.location.href = result.checkoutUrl;
      return;
    }
    if (result.alreadyPaid) {
      setAuthorizedMessage("This screening request has already been paid for.");
    }
  }

  /** Purely a navigation change - every step's own state (address, dimensions, placement, ...) is
   * already held in this component's state and is never cleared on a step change, so moving back
   * and then forward again shows exactly what the user already entered. Never re-submits anything
   * to the server by itself. */
  function goToPreviousStep() {
    const currentIndex = visibleSteps.findIndex((s) => s.key === step);
    if (currentIndex > 0) setStep(visibleSteps[currentIndex - 1]!.key);
  }

  // Units 7-8 - a fence or deck has no placement step, so its tracker and back-navigation skip it.
  const visibleSteps =
    projectType === ProjectType.PROPERTY_POTENTIAL
      ? STEPS.filter((s) => s.key !== "DETAILS" && s.key !== "PLACEMENT") // the whole-property report has no project details and no placement
      : projectType === ProjectType.FENCE || projectType === ProjectType.DECK || isAttached
        ? STEPS.filter((s) => s.key !== "PLACEMENT")
        : STEPS;

  return (
    // Layout pass (2026-08-30) - the Placement step specifically needs more horizontal room than
    // Container's shared max-w-3xl (768px) allows, for its two-column map+controls layout
    // (ParcelPlacementMap.tsx targets ~1000px internally). Widening Container itself would widen
    // EVERY step/page that uses it - out of scope ("prefer widening this Placement-step layout
    // specifically") - so this inlines Container's own classes with a step-conditional max-width
    // instead, touching nothing else.
    <div className={`mx-auto w-full px-4 py-8 sm:px-6 lg:px-8 ${step === "PLACEMENT" ? "max-w-[1000px]" : "max-w-3xl"}`}>
      <StepTracker step={step} steps={visibleSteps} />

      {step === "ADDRESS" && (
        <Card>
          <h1 className="text-lg font-semibold text-slate-900">Where is the project?</h1>
          <p className="mt-1 text-sm text-slate-500">Enter the property address to look up its parcel.</p>
          <form
            aria-busy={lookupStage !== null}
            onSubmit={(e) => {
              e.preventDefault();
              void submitAddress();
            }}
          >
            <label className="mt-4 block text-sm font-medium text-slate-700">
              Property address
              <input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                readOnly={lookupStage !== null}
                aria-label="Property address"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 read-only:bg-slate-50 read-only:text-slate-600"
              />
            </label>
            <Button variant="primary" type="submit" className="mt-4" disabled={lookupStage !== null}>
              {lookupStage !== null && <ButtonSpinner />}
              {lookupStage !== null ? "Searching…" : "Find parcel"}
            </Button>
          </form>
          {/* One region, always the same height: the lookup status or the error, so starting/finishing a lookup never moves the page. */}
          <div className="mt-4">
            <LookupLoading stage={lookupStage} error={addressError} />
          </div>

          {pendingClarification && (
            <div role="alert" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4">
              {pendingClarification.candidates.length === 1 ? (
                <>
                  <p className="text-sm text-amber-900">
                    We found this parcel but couldn&apos;t independently verify it ({pendingClarification.reason.toLowerCase().replace(/_/g, " ")}).
                  </p>
                  <p className="mt-2 text-sm font-semibold text-slate-900">
                    {pendingClarification.candidates[0]!.canonicalAddress ?? `Parcel ${pendingClarification.candidates[0]!.parcelId}`}
                  </p>
                  <p className="mt-2 text-sm text-amber-900">Is this the property you want to evaluate?</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button variant="primary" disabled={lookupStage !== null} onClick={() => confirmParcelCandidate(pendingClarification.candidates[0]!)}>
                      Yes, this is the property
                    </Button>
                    <Button variant="secondary" onClick={() => setPendingClarification(null)}>
                      No, let me revise the address
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-sm text-amber-900">We found more than one possible match. Which one is the property you want to evaluate?</p>
                  <div className="mt-3 flex flex-col items-start gap-2">
                    {pendingClarification.candidates.map((c) => (
                      <Button key={c.parcelId} variant="secondary" disabled={lookupStage !== null} onClick={() => confirmParcelCandidate(c)}>
                        {c.canonicalAddress ?? `Parcel ${c.parcelId}`}
                      </Button>
                    ))}
                  </div>
                  <Button variant="ghost" className="mt-2" onClick={() => setPendingClarification(null)}>
                    None of these - let me revise the address
                  </Button>
                </>
              )}
            </div>
          )}
        </Card>
      )}

      {step === "TYPE" && (
        <Card>
          <p className="text-sm text-slate-500">
            Parcel confirmed: <span className="font-medium text-slate-900">{parcelId}</span>
          </p>
          {/* A fixed-height line: "Checking zoning…" while the advisory loads, then the zone, so the buttons below never shift. */}
          <p role="status" aria-live="polite" className="mt-1 grid text-sm text-slate-500">
            <span className="col-start-1 row-start-1">
              {zoningAdvisory === null ? (
                zoningCheckFailed ? null : "Checking zoning…"
              ) : zoningAdvisory.zoneLabels.length > 0 ? (
                <>
                  Seattle zoning data maps this property as <span className="font-medium text-slate-900">{zoningAdvisory.zoneLabels.join(" and ")}</span>.
                </>
              ) : null}
            </span>
            {/* Reserves the height of the zone sentence (which can wrap on a narrow screen) while it loads, so the buttons below do not move. */}
            <span aria-hidden="true" className="invisible col-start-1 row-start-1">
              Seattle zoning data maps this property as LR1 (M).
            </span>
          </p>
          <h1 className="mt-2 text-lg font-semibold text-slate-900">What are you planning to build?</h1>
          {(() => {
            // One plain-language explanation of the zoning situation, shown once (the buttons below only say which types are not yet available).
            const first = Object.values(zoningAdvisory?.byProjectType ?? {}).find((e) => e.eligible === false);
            return first?.message ? <p className="mt-2 max-w-xl text-sm text-slate-600">{first.message}</p> : null;
          })()}
          {availableProjectTypes.includes(ProjectType.PROPERTY_POTENTIAL) && (
            <div className="mt-4 rounded-xl border border-indigo-200 bg-indigo-50 p-4">
              <p className="text-sm font-semibold text-slate-900">Not sure what to build? See what this property could support.</p>
              <p className="mt-1 text-sm text-slate-600">
                A whole-property report: what the zoning and mapped conditions allow or get in the way of for an ADU, garage, shed, deck or fence, and what to check before you spend money. It does not check where something would fit on the lot. You don&apos;t need to enter any project details.
              </p>
              <Button variant="primary" className="mt-3" disabled={settingUpPotential || zoningAdvisory?.byProjectType["property-potential"]?.eligible === false} onClick={() => void selectPropertyPotential()}>
                {settingUpPotential ? "Setting up your report…" : "What can I build here?"}
                {zoningAdvisory?.byProjectType["property-potential"]?.eligible === false ? " - not available for this property" : ""}
              </Button>
              {serverErrors.length > 0 && projectType === null && (
                <p role="alert" className="mt-2 text-sm text-amber-800">
                  {serverErrors[0]}
                </p>
              )}
            </div>
          )}
          {availableProjectTypes.includes(ProjectType.PROPERTY_POTENTIAL) && <p className="mt-4 text-sm font-medium text-slate-700">Or screen one specific project:</p>}
          <div className="mt-2 flex flex-col items-start gap-2">
            {(
              [
                [ProjectType.SHED, "shed", "Screen a shed / accessory structure"],
                [ProjectType.GARAGE, "garage", "Screen a detached garage"],
                [ProjectType.FENCE, "fence", "Screen a fence"],
                [ProjectType.DECK, "deck", "Screen a deck"],
              ] as const
            )
              .filter(([type]) => availableProjectTypes.includes(type))
              .map(([type, key, label]) => {
                const blocked = zoningAdvisory?.byProjectType[key]?.eligible === false;
                return (
                  <Button key={type} variant="primary" disabled={blocked} onClick={() => selectProjectType(type)}>
                    {label}
                    {blocked ? " - not yet available for this zone" : ""}
                  </Button>
                );
              })}
            {availableProjectTypes.includes(ProjectType.ADU) &&
              (
                [
                  ["NEW", "Screen a new detached ADU (backyard cottage)"],
                  ["CONVERSION", "Screen converting an existing garage or shed into an ADU"],
                  ["ATTACHED", "Screen an ADU inside or attached to my house (basement, attic, garage, addition)"],
                ] as const
              ).map(([mode, label]) => {
                const blocked = zoningAdvisory?.byProjectType["adu"]?.eligible === false;
                return (
                  <Button key={mode} variant="primary" disabled={blocked} onClick={() => selectProjectType(ProjectType.ADU, mode)}>
                    {label}
                    {blocked ? " - not yet available for this zone" : ""}
                  </Button>
                );
              })}
          </div>
          <Button variant="secondary" className="mt-4" onClick={goToPreviousStep}>
            &larr; Previous
          </Button>
        </Card>
      )}

      {step === "DETAILS" && projectType === ProjectType.FENCE && <FenceDetailsForm onSubmit={submitFence} onBack={goToPreviousStep} serverErrors={serverErrors} />}

      {step === "DETAILS" && projectType === ProjectType.DECK && <DeckDetailsForm onSubmit={submitDeck} onBack={goToPreviousStep} serverErrors={serverErrors} />}

      {step === "DETAILS" && isAttached && (
        <AduAttachedDetailsForm onSubmit={submitAduAttached} onBack={goToPreviousStep} serverErrors={serverErrors} initial={aduAttached ?? undefined} />
      )}

      {step === "DETAILS" && projectType === ProjectType.ADU && !isConversion && !isAttached && (
        <AduDetailsForm onSubmit={submitAduDetails} onBack={goToPreviousStep} serverErrors={serverErrors} initial={aduDetails ?? undefined} />
      )}

      {step === "DETAILS" && isConversion && (
        <AduConversionDetailsForm onSubmit={submitAduConversionDetails} onBack={goToPreviousStep} serverErrors={serverErrors} initial={aduConversion ?? undefined} />
      )}

      {step === "DETAILS" && projectType !== ProjectType.FENCE && projectType !== ProjectType.DECK && projectType !== ProjectType.ADU && (
        <Card>
          <h1 className="text-lg font-semibold text-slate-900">{projectType === ProjectType.GARAGE ? "Detached garage details" : "Shed details"}</h1>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <label className="block text-sm font-medium text-slate-700">
              Width (ft)
              <input
                type="number"
                value={dimensions.widthFt}
                onChange={(e) => setDimensions((d) => ({ ...d, widthFt: Number(e.target.value) }))}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </label>
            <label className="block text-sm font-medium text-slate-700">
              Depth (ft)
              <input
                type="number"
                value={dimensions.depthFt}
                onChange={(e) => setDimensions((d) => ({ ...d, depthFt: Number(e.target.value) }))}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </label>
            <label className="block text-sm font-medium text-slate-700">
              Height (ft)
              <input
                type="number"
                value={dimensions.heightFt}
                onChange={(e) => setDimensions((d) => ({ ...d, heightFt: Number(e.target.value) }))}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </label>
          </div>
          <label className="mt-4 flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={dimensions.alleyAdjacent}
              onChange={(e) => setDimensions((d) => ({ ...d, alleyAdjacent: e.target.checked }))}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            Rear lot line is alley-adjacent
          </label>

          {projectType === ProjectType.SHED && (
            <>
              <fieldset className="mt-6 rounded-lg border border-slate-200 p-4">
                <legend className="px-1 text-sm font-semibold text-slate-900">What will the shed sit on?</legend>
                <div className="mt-3 flex flex-col gap-2">
                  {(
                    [
                      [FoundationType.SLAB_ON_GRADE, "Slab"],
                      [FoundationType.PIER_BLOCKS, "Pier blocks"],
                      [FoundationType.ON_SOIL, "On soil"],
                      [FoundationType.FROST_FOOTING, "A footing that goes below frost line"],
                      [FoundationType.PILES, "Piles or pin piles"],
                      [FoundationType.WOOD_FOUNDATION, "A wood foundation"],
                    ] as const
                  ).map(([value, label]) => (
                    <label key={value} className="flex items-center gap-2 text-sm text-slate-700">
                      <input
                        type="radio"
                        name="foundationType"
                        checked={shedPermitIntake.foundationType === value}
                        onChange={() => setShedPermitIntake((s) => ({ ...s, foundationType: value }))}
                        className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      {label}
                    </label>
                  ))}
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="foundationType"
                      checked={shedPermitIntake.foundationType === undefined}
                      onChange={() => setShedPermitIntake((s) => ({ ...s, foundationType: undefined }))}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Not sure yet
                  </label>
                </div>
              </fieldset>

              <fieldset className="mt-4 rounded-lg border border-slate-200 p-4">
                <legend className="px-1 text-sm font-semibold text-slate-900">Will the shed be attached to your house or another building?</legend>
                <div className="mt-3 flex flex-col gap-2">
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="shedAttachment"
                      checked={shedPermitIntake.attachment === ShedAttachment.DETACHED}
                      onChange={() => setShedPermitIntake((s) => ({ ...s, attachment: ShedAttachment.DETACHED }))}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Detached
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="shedAttachment"
                      checked={shedPermitIntake.attachment === ShedAttachment.ATTACHED}
                      onChange={() => setShedPermitIntake((s) => ({ ...s, attachment: ShedAttachment.ATTACHED }))}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Attached
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="shedAttachment"
                      checked={shedPermitIntake.attachment === undefined}
                      onChange={() => setShedPermitIntake((s) => ({ ...s, attachment: undefined }))}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Not sure yet
                  </label>
                </div>
              </fieldset>

              <fieldset className="mt-4 rounded-lg border border-slate-200 p-4">
                <legend className="px-1 text-sm font-semibold text-slate-900">What will you mainly use it for?</legend>
                <div className="mt-3 flex flex-col gap-2">
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="shedIntendedUse"
                      checked={shedPermitIntake.intendedUse === ShedIntendedUse.STORAGE}
                      onChange={() => setShedPermitIntake((s) => ({ ...s, intendedUse: ShedIntendedUse.STORAGE }))}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Storage
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="shedIntendedUse"
                      checked={shedPermitIntake.intendedUse === ShedIntendedUse.GREENHOUSE_PLANTS}
                      onChange={() => setShedPermitIntake((s) => ({ ...s, intendedUse: ShedIntendedUse.GREENHOUSE_PLANTS }))}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Greenhouse or growing plants
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="shedIntendedUse"
                      checked={shedPermitIntake.intendedUse === ShedIntendedUse.OCCUPIABLE}
                      onChange={() => setShedPermitIntake((s) => ({ ...s, intendedUse: ShedIntendedUse.OCCUPIABLE }))}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Something else
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="shedIntendedUse"
                      checked={shedPermitIntake.intendedUse === undefined}
                      onChange={() => setShedPermitIntake((s) => ({ ...s, intendedUse: undefined }))}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Not sure yet
                  </label>
                </div>
              </fieldset>

              {showRoofOverhangQuestion && (
                <fieldset className="mt-4 rounded-lg border border-slate-200 p-4">
                  <legend className="px-1 text-sm font-semibold text-slate-900">Does the roof extend beyond the shed&apos;s walls (eaves/overhangs)?</legend>
                  <div className="mt-3 flex flex-col gap-2">
                    <label className="flex items-center gap-2 text-sm text-slate-700">
                      <input
                        type="radio"
                        name="roofOverhang"
                        checked={shedPermitIntake.roofOverhangExtendsBeyondWalls === false}
                        onChange={() => setShedPermitIntake((s) => ({ ...s, roofOverhangExtendsBeyondWalls: false, roofOverhangApproxIn: undefined }))}
                        className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      No
                    </label>
                    <label className="flex items-center gap-2 text-sm text-slate-700">
                      <input
                        type="radio"
                        name="roofOverhang"
                        checked={shedPermitIntake.roofOverhangExtendsBeyondWalls === true}
                        onChange={() => setShedPermitIntake((s) => ({ ...s, roofOverhangExtendsBeyondWalls: true }))}
                        className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      Yes
                    </label>
                    {shedPermitIntake.roofOverhangExtendsBeyondWalls === true && (
                      <label className="ml-6 block text-sm text-slate-700">
                        Roughly how far, in inches? (Doesn&apos;t need to be exact — optional)
                        <input
                          type="number"
                          min={0}
                          value={shedPermitIntake.roofOverhangApproxIn ?? ""}
                          onChange={(e) => setShedPermitIntake((s) => ({ ...s, roofOverhangApproxIn: e.target.value === "" ? undefined : Number(e.target.value) }))}
                          className="mt-1 block w-40 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                        />
                      </label>
                    )}
                    <label className="flex items-center gap-2 text-sm text-slate-700">
                      <input
                        type="radio"
                        name="roofOverhang"
                        checked={shedPermitIntake.roofOverhangExtendsBeyondWalls === undefined}
                        onChange={() => setShedPermitIntake((s) => ({ ...s, roofOverhangExtendsBeyondWalls: undefined, roofOverhangApproxIn: undefined }))}
                        className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      Not sure
                    </label>
                  </div>
                </fieldset>
              )}

              {showStructuralSpanQuestion && (
                <fieldset className="mt-4 rounded-lg border border-slate-200 p-4">
                  <legend className="px-1 text-sm font-semibold text-slate-900">Roof framing span</legend>
                  <label className="block text-sm text-slate-700">
                    About how far does the longest structural beam span, in feet? (Doesn&apos;t need to be exact — roughly the widest unsupported distance the roof framing crosses.)
                    <input
                      type="number"
                      min={0}
                      value={shedPermitIntake.structuralSpanFt ?? ""}
                      onChange={(e) => setShedPermitIntake((s) => ({ ...s, structuralSpanFt: e.target.value === "" ? undefined : Number(e.target.value) }))}
                      className="mt-1 block w-40 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    />
                  </label>
                  <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={shedPermitIntake.usesManufacturedTruss ?? false}
                      onChange={(e) => setShedPermitIntake((s) => ({ ...s, usesManufacturedTruss: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Uses a manufactured or engineered roof truss
                  </label>
                </fieldset>
              )}

              <fieldset className="mt-4 rounded-lg border border-slate-200 p-4">
                <legend className="px-1 text-sm font-semibold text-slate-900">Planning to add any of these? (optional)</legend>
                <p className="text-sm text-slate-500">Helps us flag separate permits you may need.</p>
                <div className="mt-3 flex flex-col gap-2">
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={shedPermitIntake.utilityElectrical}
                      onChange={(e) => setShedPermitIntake((s) => ({ ...s, utilityElectrical: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Electrical
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={shedPermitIntake.utilityPlumbing}
                      onChange={(e) => setShedPermitIntake((s) => ({ ...s, utilityPlumbing: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Plumbing
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={shedPermitIntake.utilityMechanical}
                      onChange={(e) => setShedPermitIntake((s) => ({ ...s, utilityMechanical: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Mechanical/HVAC
                  </label>
                </div>
              </fieldset>
            </>
          )}

          {projectType === ProjectType.GARAGE && (
            <>
              <fieldset className="mt-6 rounded-lg border border-slate-200 p-4">
                <legend className="px-1 text-sm font-semibold text-slate-900">Existing structures on this parcel</legend>
                <p className="text-sm text-slate-500">
                  Enter the combined square footage of existing structures on this parcel that would count
                  toward SMC lot-coverage - garages, sheds, other accessory buildings, and the principal
                  dwelling - excluding underground portions, minor eave/roof overhangs, low decks, and small
                  unenclosed porches/steps. An approximate figure is fine. This is self-reported and the
                  resulting lot-coverage finding will always be marked &quot;requires verification,&quot;
                  regardless of what you enter (business-rules.md BR-U4-3).
                </p>
                <div className="mt-3 flex flex-col gap-2">
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="existingStructuresChoice"
                      checked={existingStructuresChoice === "ENTER"}
                      onChange={() => setExistingStructuresChoice("ENTER")}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Enter square footage
                  </label>
                  {existingStructuresChoice === "ENTER" && (
                    <input
                      type="number"
                      min={0}
                      value={existingStructuresValue}
                      onChange={(e) => setExistingStructuresValue(Number(e.target.value))}
                      aria-label="Existing structures countable square footage"
                      className="ml-6 block w-40 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    />
                  )}
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="existingStructuresChoice"
                      checked={existingStructuresChoice === "ZERO"}
                      onChange={() => setExistingStructuresChoice("ZERO")}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    There are no existing structures on this parcel
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="existingStructuresChoice"
                      checked={existingStructuresChoice === "UNANSWERED"}
                      onChange={() => setExistingStructuresChoice("UNANSWERED")}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    I don&apos;t know / skip this
                  </label>
                </div>
              </fieldset>

              <fieldset className="mt-4 rounded-lg border border-slate-200 p-4">
                <legend className="px-1 text-sm font-semibold text-slate-900">Stacked dwelling units</legend>
                <p className="text-sm text-slate-500">
                  Does this lot currently have stacked dwelling units (e.g. an apartment/condo-style building with units stacked vertically - not a single-family home, duplex, or attached townhomes)?
                </p>
                <div className="mt-3 flex flex-col gap-2">
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="stackedDwellingUnits"
                      checked={stackedDwellingUnits === true}
                      onChange={() => setStackedDwellingUnits(true)}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Yes
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="stackedDwellingUnits"
                      checked={stackedDwellingUnits === false}
                      onChange={() => setStackedDwellingUnits(false)}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    No
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="stackedDwellingUnits"
                      checked={stackedDwellingUnits === undefined}
                      onChange={() => setStackedDwellingUnits(undefined)}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    I don&apos;t know
                  </label>
                </div>
              </fieldset>

              {garageAsksAboutHouse && (
              <fieldset className="mt-4 rounded-lg border border-slate-200 p-4">
                <legend className="px-1 text-sm font-semibold text-slate-900">Driveway between the garage and the house</legend>
                <p className="text-sm text-slate-500">
                  Will a driveway or parking aisle run between the new garage and your main house? Seattle requires more separation between buildings when one does. You will confirm which building is your main house on the map, so there is no distance to measure here.
                </p>
                <div className="mt-3 flex flex-col gap-2">
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="drivewayOrAisleBetween"
                      checked={drivewayOrAisleBetween === true}
                      onChange={() => setDrivewayOrAisleBetween(true)}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Yes
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="drivewayOrAisleBetween"
                      checked={drivewayOrAisleBetween === false}
                      onChange={() => setDrivewayOrAisleBetween(false)}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    No
                  </label>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="drivewayOrAisleBetween"
                      checked={drivewayOrAisleBetween === undefined}
                      onChange={() => setDrivewayOrAisleBetween(undefined)}
                      className="h-4 w-4 border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    I don&apos;t know
                  </label>
                </div>
              </fieldset>
              )}
            </>
          )}

          <div className="mt-6 flex gap-2">
            <Button variant="secondary" onClick={goToPreviousStep}>
              &larr; Previous
            </Button>
            <Button variant="primary" onClick={() => setStep("PLACEMENT")}>
              Next: place on parcel
            </Button>
          </div>
        </Card>
      )}

      {step === "PLACEMENT" && boundaryPolygon && boundaryPolygonWgs84 && (
        <Card>
          <h1 className="text-lg font-semibold text-slate-900">Approximate placement</h1>
          {qualityCaveat && <p className="mt-1 text-sm italic text-slate-500">{qualityCaveat}</p>}
          <div className="mt-4">
            <ParcelPlacementMap
              boundaryPolygon={boundaryPolygon}
              boundaryPolygonWgs84={boundaryPolygonWgs84}
              widthFt={dimensions.widthFt}
              depthFt={dimensions.depthFt}
              structureNoun={projectType === ProjectType.ADU ? "ADU" : projectType === ProjectType.GARAGE ? "garage" : "shed"}
              hidePlacement={isConversion}
              onPlacementChange={setPlacement}
              onLotLineRolesChange={setLotLineSelection}
              initialPlacement={placement ?? undefined}
              initialLotLineSelection={lotLineSelection ?? undefined}
              existingStructures={projectType === ProjectType.SHED || garageAsksAboutHouse || projectType === ProjectType.ADU ? existingStructures : []}
              onDwellingSelectionChange={setDwellingSelection}
              initialDwellingSelection={dwellingSelection ?? undefined}
            />
          </div>
          {isConversion && (
            <fieldset className="mt-4 rounded-lg border border-slate-200 p-4">
              <legend className="px-1 text-sm font-semibold text-slate-900">Which building would you convert?</legend>
              {existingStructures.length === 0 ? (
                <p className="text-sm text-slate-600">No buildings are mapped on this parcel, so a conversion can&apos;t be screened here.</p>
              ) : (
                <>
                  <p className="text-sm text-slate-600">Choose the garage or shed (not your main house). Building numbers match the numbers shown on the map.</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {existingStructures.map((st, i) => (
                      <Button
                        key={st.outlineId}
                        variant={convertedOutlineId === st.outlineId ? "primary" : "secondary"}
                        aria-pressed={convertedOutlineId === st.outlineId}
                        onClick={() => setConvertedOutlineId(st.outlineId)}
                      >
                        Building {i + 1}
                        {st.areaSqFt ? ` (about ${Math.round(st.areaSqFt).toLocaleString("en-US")} sq ft)` : ""}
                      </Button>
                    ))}
                  </div>
                </>
              )}
            </fieldset>
          )}
          {lotLineSelection?.status === LotLineRoleStatus.INSUFFICIENT && (
            <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              {lotLineSelection.frontEdgeRef && lotLineSelection.rearEdgeRef
                ? "Your selected front and rear lines are highlighted above, but they share a corner. Front and rear can't be adjacent - please choose two lines that don't touch, so the system can identify the side lines."
                : "Lot-line roles could not be determined for this parcel shape - setback findings depending on them will show as REQUIRES VERIFICATION rather than a guess."}
            </p>
          )}
          {serverErrors.length > 0 && (
            <ul role="alert" className="mt-4 list-inside list-disc rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
              {serverErrors.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
          {/* Placement-step UX pass (2026-08-30, regression item 10) - makes incomplete
           * requirements VISIBLE rather than silently disabling Next with no explanation; only
           * ever shows whichever items are still missing. */}
          {!placementCompleteness.complete && (
            <div role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              <p className="font-medium">Before continuing:</p>
              <ul className="mt-1 list-inside list-disc">
                {placementCompleteness.missing.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="mt-4 flex gap-2">
            <Button variant="secondary" onClick={goToPreviousStep}>
              &larr; Previous
            </Button>
            <Button variant="primary" onClick={submitPlacement} disabled={!placementCompleteness.complete}>
              Next: review
            </Button>
          </div>
        </Card>
      )}

      {step === "SUMMARY" && projectType === ProjectType.FENCE && fenceConfig && (
        <>
          <Card>
            <h1 className="text-lg font-semibold text-slate-900">Review</h1>
            <p className="mt-1 text-sm text-slate-500">Your fence will be checked from these details, not from measurements of your site.</p>
            <dl className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
                <dt className="text-slate-500">Parcel</dt>
                <dd className="font-medium text-slate-900">{parcelId}</dd>
              </div>
              {describeFenceDeclaredInputs({ projectType: "fence", ...fenceConfig }).map((d) => (
                <div key={d.label} className="flex justify-between gap-4 border-b border-slate-100 pb-2">
                  <dt className="text-slate-500">{d.label}</dt>
                  <dd className="font-medium text-slate-900">{d.value}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-6 flex gap-2">
              <Button variant="secondary" onClick={goToPreviousStep}>
                &larr; Previous
              </Button>
              <Button variant="primary" onClick={checkout}>
                Continue to payment
              </Button>
            </div>
            {authorizedMessage && (
              <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                {authorizedMessage}
              </p>
            )}
          </Card>
          <SampleReportPreview />
        </>
      )}

      {step === "SUMMARY" && projectType === ProjectType.DECK && deckConfig && (
        <>
          <Card>
            <h1 className="text-lg font-semibold text-slate-900">Review</h1>
            <p className="mt-1 text-sm text-slate-500">Your deck will be checked from these details, not from measurements of your site.</p>
            <dl className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
                <dt className="text-slate-500">Parcel</dt>
                <dd className="font-medium text-slate-900">{parcelId}</dd>
              </div>
              {describeDeckDeclaredInputs({ projectType: "deck", ...deckConfig }).map((d) => (
                <div key={d.label} className="flex justify-between gap-4 border-b border-slate-100 pb-2">
                  <dt className="text-slate-500">{d.label}</dt>
                  <dd className="font-medium text-slate-900">{d.value}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-6 flex gap-2">
              <Button variant="secondary" onClick={goToPreviousStep}>
                &larr; Previous
              </Button>
              <Button variant="primary" onClick={checkout}>
                Continue to payment
              </Button>
            </div>
            {authorizedMessage && (
              <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                {authorizedMessage}
              </p>
            )}
          </Card>
        </>
      )}

      {step === "SUMMARY" && isAttached && aduAttached && (
        <>
          <Card>
            <h1 className="text-lg font-semibold text-slate-900">Review</h1>
            <dl className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
                <dt className="text-slate-500">Parcel</dt>
                <dd className="font-medium text-slate-900">{parcelId}</dd>
              </div>
              {describeAduDeclaredInputs({
                projectType: "adu",
                ...aduAttached,
                attached: { grossFloorAreaSqFt: aduAttached.grossFloorAreaSqFt, includesAddition: aduAttached.includesAddition, portionExistedBeforeJuly2023: aduAttached.portionExistedBeforeJuly2023 },
                alleyAdjacent: false,
              }).map((row) => (
                <div key={row.label} className="flex justify-between gap-4 border-b border-slate-100 pb-2">
                  <dt className="text-slate-500">{row.label}</dt>
                  <dd className="font-medium text-slate-900">{row.value}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-6 flex gap-2">
              <Button variant="secondary" onClick={goToPreviousStep}>
                &larr; Previous
              </Button>
              <Button variant="primary" onClick={checkout}>
                Continue to payment
              </Button>
            </div>
            {authorizedMessage && (
              <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                {authorizedMessage}
              </p>
            )}
          </Card>
        </>
      )}

      {step === "SUMMARY" && projectType === ProjectType.PROPERTY_POTENTIAL && (
        <Card>
          <h1 className="text-lg font-semibold text-slate-900">Review</h1>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
              <dt className="text-slate-500">Parcel</dt>
              <dd className="font-medium text-slate-900">{parcelId}</dd>
            </div>
            <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
              <dt className="text-slate-500">Report</dt>
              <dd className="font-medium text-slate-900">Property development potential</dd>
            </div>
          </dl>
          <p className="mt-4 text-sm text-slate-600">
            You&apos;ll get an overview of the property&apos;s zoning and existing buildings, how an ADU, detached garage, shed, deck and fence each look at the property level, what is mapped on the lot, and what to investigate first. It does not check whether something would fit: setbacks and separations depend on where it would stand, so they are shown as limits rather than judged.
          </p>
          <div className="mt-6 flex gap-3">
            <Button variant="secondary" onClick={goToPreviousStep}>
              &larr; Previous
            </Button>
            <Button variant="primary" onClick={checkout}>
              Continue to payment
            </Button>
          </div>
          {authorizedMessage && (
            <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              {authorizedMessage}
            </p>
          )}
        </Card>
      )}

      {step === "SUMMARY" && !isAttached && projectType !== ProjectType.FENCE && projectType !== ProjectType.DECK && projectType !== ProjectType.PROPERTY_POTENTIAL && (
        <>
          <Card>
            <h1 className="text-lg font-semibold text-slate-900">Review</h1>
            <dl className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
                <dt className="text-slate-500">Parcel</dt>
                <dd className="font-medium text-slate-900">{parcelId}</dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
                <dt className="text-slate-500">{projectType === ProjectType.GARAGE ? "Detached garage" : isConversion ? "Detached ADU (conversion)" : projectType === ProjectType.ADU ? "Detached ADU" : "Shed"}</dt>
                <dd className="font-medium text-slate-900">
                  {isConversion
                    ? `Existing building ${existingStructures.findIndex((st) => st.outlineId === convertedOutlineId) + 1}`
                    : `${dimensions.widthFt}ft x ${dimensions.depthFt}ft x ${dimensions.heightFt}ft${dimensions.alleyAdjacent ? " (alley-adjacent)" : ""}`}
                </dd>
              </div>
              {isConversion &&
                aduConversion &&
                describeAduDeclaredInputs({
                  projectType: "adu",
                  ...aduConversion,
                  conversion: {
                    structureAreaSqFt: existingStructures.find((st) => st.outlineId === convertedOutlineId)?.areaSqFt,
                    existedBeforeJuly2023: aduConversion.existedBeforeJuly2023,
                    keepsFootprintAndHeight: aduConversion.keepsFootprintAndHeight,
                  },
                })
                  .filter((row) => !["Type of ADU", "Rear lot line is on an alley"].includes(row.label))
                  .map((row) => (
                    <div key={row.label} className="flex justify-between gap-4 border-b border-slate-100 pb-2">
                      <dt className="text-slate-500">{row.label}</dt>
                      <dd className="font-medium text-slate-900">{row.value}</dd>
                    </div>
                  ))}
              {projectType === ProjectType.ADU && !isConversion && aduDetails &&
                describeAduDeclaredInputs({ projectType: "adu", ...aduDetails })
                  .filter((row) => !["Type of ADU", "Footprint", "Height", "Rear lot line is on an alley"].includes(row.label))
                  .map((row) => (
                    <div key={row.label} className="flex justify-between gap-4 border-b border-slate-100 pb-2">
                      <dt className="text-slate-500">{row.label}</dt>
                      <dd className="font-medium text-slate-900">{row.value}</dd>
                    </div>
                  ))}
              {projectType === ProjectType.GARAGE && (
                <>
                  <div className="flex justify-between gap-4 border-b border-slate-100 pb-2">
                    <dt className="text-slate-500">Existing structures</dt>
                    <dd className="font-medium text-slate-900">
                      {existingStructuresFootprintSqFt === undefined ? "not answered" : `${existingStructuresFootprintSqFt} sq ft (self-reported)`}
                    </dd>
                  </div>
                  <div className={`flex justify-between gap-4 ${garageAsksAboutHouse ? "border-b border-slate-100 " : ""}pb-2`}>
                    <dt className="text-slate-500">Stacked dwelling units</dt>
                    <dd className="font-medium text-slate-900">
                      {stackedDwellingUnits === undefined ? "not answered" : stackedDwellingUnits ? "yes" : "no"}
                    </dd>
                  </div>
                  {garageAsksAboutHouse && (
                    <div className="flex justify-between gap-4 pb-2">
                      <dt className="text-slate-500">Driveway between garage and house</dt>
                      <dd className="font-medium text-slate-900">
                        {drivewayOrAisleBetween === undefined ? "not answered" : drivewayOrAisleBetween ? "yes" : "no"}
                      </dd>
                    </div>
                  )}
                </>
              )}
            </dl>
            {boundaryPolygonWgs84 && (placement || isConversion) && (
              <div className="mt-4 overflow-hidden rounded-lg border border-slate-200">
                <ReviewPlacementMap
                  boundaryPolygonWgs84={boundaryPolygonWgs84}
                  anchor={isConversion ? undefined : placement?.anchor}
                  orientationDeg={isConversion ? undefined : placement?.orientationDeg}
                  convertedOutlineId={isConversion ? convertedOutlineId ?? undefined : undefined}
                  widthFt={isConversion ? undefined : dimensions.widthFt}
                  depthFt={isConversion ? undefined : dimensions.depthFt}
                  existingStructures={projectType === ProjectType.SHED || garageAsksAboutHouse || projectType === ProjectType.ADU ? existingStructures : []}
                  selectedDwellingOutlineId={dwellingSelection?.status === "SELECTED" ? dwellingSelection.outlineId : undefined}
                  frontEdgeRef={lotLineSelection?.frontEdgeRef}
                  rearEdgeRef={lotLineSelection?.rearEdgeRef}
                  streetFrontageEdgeRefs={lotLineSelection?.streetFrontageEdgeRefs}
                />
              </div>
            )}
            {lotLineSelection?.status === LotLineRoleStatus.INSUFFICIENT && lotLineSelection.frontEdgeRef && lotLineSelection.rearEdgeRef && (
              <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                Your selected front and rear lines are shown above, but they share a corner. Front and rear can&apos;t be adjacent, so setback findings for the sides will show as REQUIRES VERIFICATION in your report rather than a guess. Go back to Placement and choose two lines that don&apos;t touch.
              </p>
            )}
            <div className="mt-6 flex gap-2">
              <Button variant="secondary" onClick={goToPreviousStep}>
                &larr; Previous
              </Button>
              <Button variant="primary" onClick={checkout}>
                Continue to payment
              </Button>
            </div>
            {authorizedMessage && (
              <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                {authorizedMessage}
              </p>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
