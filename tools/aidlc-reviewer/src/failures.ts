/**
 * Why a review did not happen. Every one of these is "NOT REVIEWED": none of them is ever an approval, and none is ever written to the decision log.
 *
 *   CONFIGURATION   the reviewer is not set up to make a request (no usable credential, an unresolved placeholder, a model that does not exist for this key)
 *   AUTHENTICATION  the provider rejected the credential, or the credential may not use what was asked
 *   BILLING         the account cannot pay for the request (no credits, quota exhausted)
 *   RATE_LIMIT      too many requests right now; waiting may help
 *   EXECUTION       anything else: network, timeout, provider error, unusable model output, unreadable review input
 */

export type FailureCategory = "CONFIGURATION" | "AUTHENTICATION" | "BILLING" | "RATE_LIMIT" | "EXECUTION";

export class ReviewFailedError extends Error {
  constructor(
    message: string,
    readonly category: FailureCategory = "EXECUTION",
    readonly cause?: unknown
  ) {
    super(message);
    this.name = "ReviewFailedError";
  }
}

/** Strips anything that looks like a credential out of error text before it can be shown or logged. */
export function redactSecrets(text: string): string {
  return text.replace(/\bsk-[A-Za-z0-9_*-]{5,}/g, "sk-***REDACTED***").replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer ***REDACTED***");
}

export function describeError(cause: unknown): string {
  return redactSecrets(cause instanceof Error ? cause.message : String(cause));
}

/** Classifies a failure thrown by the provider SDK (or the network under it). Billing is checked before rate limiting: both arrive as HTTP 429. */
export function classifyProviderError(cause: unknown): FailureCategory {
  const e = (typeof cause === "object" && cause !== null ? cause : {}) as { status?: unknown; code?: unknown; type?: unknown; message?: unknown; error?: { code?: unknown; type?: unknown } };
  const status = typeof e.status === "number" ? e.status : undefined;
  const codes = [e.code, e.type, e.error?.code, e.error?.type].filter((c): c is string => typeof c === "string").join(" ");
  const message = typeof e.message === "string" ? e.message : String(cause);
  if (status === 402 || /insufficient_quota|billing_hard_limit|billing_not_active/i.test(codes) || /no credits|add credits|insufficient[_ ]quota|exceeded your current quota|billing/i.test(message)) return "BILLING";
  if (status === 401 || status === 403) return "AUTHENTICATION";
  if (status === 429) return "RATE_LIMIT";
  if (status === 404 || /model_not_found/i.test(codes)) return "CONFIGURATION";
  return "EXECUTION";
}

const NEXT_STEP: Record<FailureCategory, string> = {
  CONFIGURATION: "Fix the reviewer's configuration (see tools/aidlc-reviewer/README.md, 'Credential'), then run `npm run smoke` in tools/aidlc-reviewer.",
  AUTHENTICATION: "The credential was rejected. Replace it with a valid key (see README.md, 'Credential'), then run `npm run smoke`.",
  BILLING: "The provider account cannot pay for this request. Add credits or raise the limit in the provider's billing settings, then run `npm run smoke`.",
  RATE_LIMIT: "The provider is rate limiting. Wait and retry.",
  EXECUTION: "The review did not complete. Check the message and retry; run `npm run smoke` to separate a provider problem from a problem with this request.",
};

export function nextStepFor(category: FailureCategory): string {
  return NEXT_STEP[category];
}
