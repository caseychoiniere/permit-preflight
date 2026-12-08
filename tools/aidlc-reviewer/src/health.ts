/**
 * Smoke test: is the reviewer able to review right now? Checks the configuration (credential, trusted instructions, decision log) and, unless asked not to, sends one tiny
 * request to the real model. It is NOT a review: it returns no decision, writes nothing to the decision log, and a healthy result approves nothing.
 */

import { resolveCredential, readMacKeychain, type CredentialSource } from "./credentials.js";
import { classifyProviderError, describeError, nextStepFor, ReviewFailedError, type FailureCategory } from "./failures.js";
import { MODEL, type ReviewClient } from "./review.js";
import { createProviderClient } from "./client.js";
import { loadTrustedInstructions } from "./context.js";
import { readAllDecisions } from "./decision-log.js";

export interface HealthReport {
  available: boolean;
  /** False when only the configuration was checked: availability of the provider is then unknown. */
  liveProbeRun: boolean;
  model: string;
  credentialSource?: CredentialSource;
  category?: FailureCategory;
  detail: string;
  nextStep?: string;
}

export interface HealthDeps {
  env?: NodeJS.ProcessEnv;
  readKeychain?: () => string | undefined;
  createClient?: (apiKey: string) => ReviewClient;
}

function unavailable(category: FailureCategory, detail: string, extra: Partial<HealthReport> = {}): HealthReport {
  return { available: false, liveProbeRun: false, model: MODEL, category, detail, nextStep: nextStepFor(category), ...extra };
}

export async function checkReviewerHealth(options: { live: boolean }, deps: HealthDeps = {}): Promise<HealthReport> {
  let credential;
  try {
    credential = resolveCredential(deps.env ?? process.env, deps.readKeychain ?? readMacKeychain);
  } catch (cause) {
    return unavailable(cause instanceof ReviewFailedError ? cause.category : "CONFIGURATION", describeError(cause));
  }

  try {
    loadTrustedInstructions();
    readAllDecisions();
  } catch (cause) {
    return unavailable("CONFIGURATION", `The reviewer's instructions or decision log could not be read: ${describeError(cause)}`, { credentialSource: credential.source });
  }

  if (!options.live) {
    return { available: false, liveProbeRun: false, model: MODEL, credentialSource: credential.source, detail: "Configuration looks usable. The provider was not contacted, so availability is not established." };
  }

  try {
    const client = (deps.createClient ?? createProviderClient)(credential.key);
    const response = await client.responses.create({ model: MODEL, store: false, reasoning: { effort: "low" }, max_output_tokens: 256, input: "Availability check. Reply with the single word OK." });
    // Running out of the tiny output budget still proves the credential, the account and the model all work.
    const answered = !response.status || response.status === "completed" || (response.status === "incomplete" && response.incomplete_details?.reason === "max_output_tokens");
    if (!answered) return unavailable("EXECUTION", `The probe did not complete (status=${response.status}).`, { liveProbeRun: true, credentialSource: credential.source });
  } catch (cause) {
    const category = classifyProviderError(cause);
    // `security add-generic-password -w` with no value prompts through a 128-character buffer, so a longer key is stored cut off.
    const hint = category === "AUTHENTICATION" && credential.source === "keychain" && credential.key.length === 128
      ? " The Keychain value is exactly 128 characters, which is what macOS's password prompt truncates to: store it again as described in README.md, 'Credential'."
      : "";
    return unavailable(category, describeError(cause) + hint, { liveProbeRun: true, credentialSource: credential.source });
  }

  return { available: true, liveProbeRun: true, model: MODEL, credentialSource: credential.source, detail: "The reviewer answered a probe request. This is not a review and approves nothing." };
}
