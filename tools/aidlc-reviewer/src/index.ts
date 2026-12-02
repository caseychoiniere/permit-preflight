#!/usr/bin/env node
/**
 * aidlc-reviewer MCP server.
 *
 * Exposes one tool, `review_gate` (Claude-visible as `aidlc-reviewer.review_gate`), backed by an
 * independent OpenAI reviewer with bounded delegated authority over routine AIDLC workflow gates.
 * See .ai/reviewer/decision-policy.md for the authority boundary and CLAUDE.md's "Delegated
 * AIDLC Approval" section for how Claude Code is expected to use this tool.
 *
 * A second tool, `reviewer_health`, is a smoke test: it says whether a review could run, and decides nothing.
 *
 * Tool failure (unusable credential, rejected credential, billing, rate limit, network failure,
 * malformed model output, an invariant violation, a decision that cannot be recorded) is always
 * surfaced as an MCP tool error (isError: true) naming its category - never as a decision, and
 * never appended to the audit log. A failed review must never be interpreted as approval.
 */

import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ReviewGateInputShape, ReviewGateInputSchema } from "./schemas.js";
import { buildReviewContext, ContextBuildError } from "./context.js";
import { requestReview, requireApiKey, type ReviewClient } from "./review.js";
import { appendDecision } from "./decision-log.js";
import { describeError, nextStepFor, ReviewFailedError, type FailureCategory } from "./failures.js";
import { createProviderClient } from "./client.js";
import { checkReviewerHealth, type HealthDeps } from "./health.js";

/** Every way a review can fail to happen is reported the same way: an MCP error that names its category and says it approved nothing. */
function failureResult(category: FailureCategory, message: string): CallToolResult {
  return {
    content: [{ type: "text", text: `REVIEW NOT PERFORMED [${category}] - failing closed, this is NOT an approval.\n${message}\nNext step: ${nextStepFor(category)}` }],
    structuredContent: { reviewPerformed: false, approved: false, category, message },
    isError: true,
  };
}

function failureFrom(cause: unknown): CallToolResult {
  return failureResult(cause instanceof ReviewFailedError ? cause.category : "EXECUTION", describeError(cause));
}

export interface HandleReviewGateDeps {
  /** Injected in tests to avoid real OpenAI calls. Defaults to a real client using the resolved credential. */
  client?: ReviewClient;
  /** Injected in tests: where the credential is looked for. */
  env?: NodeJS.ProcessEnv;
  readKeychain?: () => string | undefined;
}

/**
 * The full review_gate handler, factored out of the MCP tool registration so it can be called
 * directly in tests without spinning up a stdio transport or making a real OpenAI request.
 */
export async function handleReviewGate(rawArgs: unknown, deps: HandleReviewGateDeps = {}): Promise<CallToolResult> {
  const parseResult = ReviewGateInputSchema.safeParse(rawArgs);
  if (!parseResult.success) {
    return failureResult("EXECUTION", `Invalid review_gate input - failing closed, not approved: ${parseResult.error.message}`);
  }
  const input = parseResult.data;

  let client = deps.client;
  if (!client) {
    try {
      // The credential is checked before any client exists: an unusable one never reaches the network.
      client = createProviderClient(requireApiKey(deps.env ?? process.env, deps.readKeychain));
    } catch (cause) {
      return failureFrom(cause);
    }
  }

  // buildReviewContext also loads the trusted instructions (system prompt + the full governing
  // policy) - see context.ts's trust-boundary note. There is no separate system-prompt load
  // here; instructions never come from anywhere but that one, server-controlled path.
  let context;
  try {
    context = buildReviewContext(input);
  } catch (cause) {
    if (cause instanceof ContextBuildError) {
      return failureResult("EXECUTION", `Could not build review context - failing closed, not approved: ${cause.message}`);
    }
    return failureFrom(cause);
  }

  let decision;
  try {
    decision = await requestReview(client, context.instructions, context.input);
  } catch (cause) {
    return failureFrom(cause);
  }

  try {
    appendDecision({
    decisionId: decision.decisionId,
    timestamp: new Date().toISOString(),
    gateId: input.gateId,
    stage: input.stage,
    gateType: input.gateType,
    unitId: input.unitId,
    decision: decision.decision,
    confidence: decision.confidence,
    authority: decision.authority,
    summary: decision.summary,
    artifactsReviewed: context.artifactsRead,
    // The full set of prior decisions actually surfaced to the reviewer - this gate's own
    // history (auto-included, see context.ts) plus whatever Claude explicitly referenced -
    // not merely whatever Claude happened to pass in input.priorDecisionIds.
    priorDecisionIds: context.priorDecisions.map((record) => record.decisionId),
    findings: decision.findings,
    requiredChanges: decision.requiredChanges,
    escalation: decision.escalation,
    });
  } catch (cause) {
    // A decision with no audit record cannot be relied on.
    return failureResult("EXECUTION", `The reviewer answered, but the decision could not be recorded in the audit log - treated as not approved: ${describeError(cause)}`);
  }

  return {
    content: [{ type: "text", text: JSON.stringify(decision, null, 2) }],
    structuredContent: decision as unknown as Record<string, unknown>,
  };
}

/** The `reviewer_health` handler. An unavailable reviewer is an MCP error, so it cannot be skimmed past. */
export async function handleReviewerHealth(args: { live?: boolean | undefined }, deps: HealthDeps = {}): Promise<CallToolResult> {
  const report = await checkReviewerHealth({ live: args.live ?? true }, deps);
  const failed = report.category !== undefined;
  const label = failed ? `UNAVAILABLE [${report.category}]` : report.available ? "AVAILABLE" : "CONFIGURED (provider not contacted)";
  return {
    content: [{ type: "text", text: `SMOKE TEST (not a review, approves nothing): ${label}\n${JSON.stringify(report, null, 2)}` }],
    structuredContent: report as unknown as Record<string, unknown>,
    ...(failed ? { isError: true } : {}),
  };
}

export function createServer(): McpServer {
  const server = new McpServer({ name: "aidlc-reviewer", version: "0.1.0" });

  server.registerTool(
    "review_gate",
    {
      title: "AIDLC Delegated Gate Reviewer",
      description:
        "Mandatory delegated AIDLC reviewer for Permit Preflight. Call this BEFORE asking the founder to approve a " +
        "routine AIDLC workflow gate: plan approval, design approval, implementation approval, test approval, a " +
        "stage transition, presenting technical alternatives, or any other routine technical/workflow decision. " +
        "An independent OpenAI reviewer evaluates the gate against .ai/reviewer/decision-policy.md and returns " +
        "one of APPROVE (continue automatically, do not ask the founder to reconfirm), REVISE (make the required " +
        "changes and resubmit the same gate, do not ask the founder whether to make them), or ESCALATE (stop " +
        "progression of the affected decision and ask the founder - only then). The reviewer independently " +
        "identifies decisions reserved to the founder (product scope, pricing/monetization, regulatory/legal " +
        "ground truth, classification semantics, legal posture, core business assumptions, material economics) " +
        "regardless of what Claude's own riskFlags say. Tool failure (missing API key, network error, malformed " +
        "or logically inconsistent model output) is returned as an MCP error and must NEVER be treated as " +
        "approval.",
      inputSchema: ReviewGateInputShape,
    },
    async (args) => handleReviewGate(args)
  );

  server.registerTool(
    "reviewer_health",
    {
      title: "AIDLC Reviewer Smoke Test",
      description:
        "Checks whether aidlc-reviewer could perform a review right now (credential, trusted instructions, decision log, and by default one tiny request to the model). " +
        "Run it before a large review. It is not a review: it returns no decision, writes nothing to the decision log, and an AVAILABLE result approves nothing.",
      inputSchema: { live: z.boolean().optional().describe("Default true. False checks configuration only, without contacting the provider.") },
    },
    async (args) => handleReviewerHealth(args)
  );

  return server;
}

async function main(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isMainModule = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMainModule) {
  main().catch((err: unknown) => {
    process.stderr.write(`aidlc-reviewer: fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
