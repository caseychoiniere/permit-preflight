/** Failure categories, exercised through the real provider SDK with a fake network underneath - so the error shapes are the SDK's own, not a guess at them. */
import { writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import OpenAI from "openai";
import { handleReviewGate } from "../src/index.js";
import { readAllDecisions, DECISIONS_LOG_PATH } from "../src/decision-log.js";
import type { ReviewClient } from "../src/review.js";
import { reviewInput } from "./helpers.js";

function sdkClient(fetchImpl: () => Promise<Response>, timeout = 5_000): ReviewClient {
  return new OpenAI({ apiKey: "sk-test-key", maxRetries: 0, timeout, fetch: fetchImpl }) as unknown as ReviewClient;
}

const reply = (status: number, error: Record<string, unknown>) => async () => new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  writeFileSync(DECISIONS_LOG_PATH, "");
});

describe("provider failures are categorized, fail closed and are never logged", () => {
  it.each([
    ["AUTHENTICATION", reply(401, { message: "Incorrect API key provided: sk-abcde*****wxyz.", code: "invalid_api_key", type: "invalid_request_error" })],
    ["AUTHENTICATION", reply(403, { message: "Project does not have access.", type: "invalid_request_error" })],
    ["BILLING", reply(429, { message: "You exceeded your current quota, please check your plan.", code: "insufficient_quota", type: "insufficient_quota" })],
    ["BILLING", reply(429, { message: "You have no credits remaining." })],
    ["BILLING", reply(402, { message: "Payment required." })],
    ["RATE_LIMIT", reply(429, { message: "Rate limit reached for requests.", code: "rate_limit_exceeded", type: "requests" })],
    ["CONFIGURATION", reply(404, { message: "The model does not exist.", code: "model_not_found" })],
    ["EXECUTION", reply(400, { message: "Invalid schema." })],
    ["EXECUTION", reply(500, { message: "The server had an error." })],
    ["EXECUTION", async () => Promise.reject(new TypeError("fetch failed"))],
  ] as [string, () => Promise<Response>][])("%s", async (category, fetchImpl) => {
    const result = await handleReviewGate(reviewInput(), { client: sdkClient(fetchImpl) });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ reviewPerformed: false, approved: false, category });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain(`REVIEW NOT PERFORMED [${category}]`);
    expect(text).toContain("NOT an approval");
    expect(text).not.toMatch(/sk-abcde/);
    expect(readAllDecisions()).toHaveLength(0);
  });

  it("a request that never answers times out as an execution failure", async () => {
    const never = new OpenAI({
      apiKey: "sk-test-key",
      maxRetries: 0,
      timeout: 50,
      fetch: ((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as typeof fetch,
    }) as unknown as ReviewClient;
    const result = await handleReviewGate(reviewInput(), { client: never });
    expect(result.structuredContent).toMatchObject({ approved: false, category: "EXECUTION" });
  });

  it.each([
    ["an incomplete response", { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output_text: '{"decision":"APPROVE"}' }],
    ["an empty response", { status: "completed", output_text: "" }],
    ["prose instead of a decision", { status: "completed", output_text: "Looks good to me, approved." }],
    ["a decision missing required fields", { status: "completed", output_text: '{"decision":"APPROVE"}' }],
  ])("%s is not an approval", async (_name, response) => {
    const result = await handleReviewGate(reviewInput(), { client: { responses: { create: async () => response } } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ approved: false, category: "EXECUTION" });
    expect(readAllDecisions()).toHaveLength(0);
  });
});
