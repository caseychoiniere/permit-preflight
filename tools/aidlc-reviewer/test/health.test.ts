import { writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, handleReviewerHealth } from "../src/index.js";
import { checkReviewerHealth } from "../src/health.js";
import { readAllDecisions, DECISIONS_LOG_PATH } from "../src/decision-log.js";
import type { ReviewClient } from "../src/review.js";
import { reviewInput } from "./helpers.js";

const env = { OPENAI_API_KEY: "sk-test-key" } as NodeJS.ProcessEnv;
const placeholder = { OPENAI_API_KEY: "${OPENAI_API_KEY}" } as NodeJS.ProcessEnv;
const noKeychain = () => undefined;

function probe(create: ReviewClient["responses"]["create"]) {
  const calls: Record<string, unknown>[] = [];
  let built = 0;
  return {
    calls,
    built: () => built,
    createClient: (): ReviewClient => {
      built += 1;
      return {
        responses: {
          create: async (params) => {
            calls.push(params);
            return create(params);
          },
        },
      };
    },
  };
}

beforeEach(() => {
  writeFileSync(DECISIONS_LOG_PATH, "");
});

describe("smoke test", () => {
  it("reports an unresolved placeholder without building a client or contacting the provider", async () => {
    const p = probe(async () => ({ status: "completed" }));
    const report = await checkReviewerHealth({ live: true }, { env: placeholder, readKeychain: noKeychain, createClient: p.createClient });
    expect(report).toMatchObject({ available: false, liveProbeRun: false, category: "CONFIGURATION" });
    expect(p.built()).toBe(0);
  });

  it("is AVAILABLE only after a live probe, which is tiny, stores nothing and logs no decision", async () => {
    const p = probe(async () => ({ status: "completed", output_text: "OK" }));
    const report = await checkReviewerHealth({ live: true }, { env, readKeychain: noKeychain, createClient: p.createClient });
    expect(report).toMatchObject({ available: true, liveProbeRun: true, credentialSource: "environment" });
    expect(p.calls).toHaveLength(1);
    expect(p.calls[0]).toMatchObject({ store: false, max_output_tokens: 256 });
    expect(JSON.stringify(report)).not.toContain("sk-test-key");
    expect(readAllDecisions()).toHaveLength(0);
  });

  it("counts running out of the probe's small output budget as reachable", async () => {
    const p = probe(async () => ({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }));
    expect((await checkReviewerHealth({ live: true }, { env, createClient: p.createClient })).available).toBe(true);
  });

  it("an offline check never claims availability", async () => {
    const p = probe(async () => ({ status: "completed" }));
    const report = await checkReviewerHealth({ live: false }, { env, createClient: p.createClient });
    expect(report).toMatchObject({ available: false, liveProbeRun: false });
    expect(report.category).toBeUndefined();
    expect(p.built()).toBe(0);
  });

  it("surfaces a billing failure as an MCP error", async () => {
    const p = probe(async () => Promise.reject(Object.assign(new Error("You have no credits remaining"), { status: 429 })));
    const result = await handleReviewerHealth({}, { env, createClient: p.createClient });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ available: false, category: "BILLING" });
    expect((result.content[0] as { text: string }).text).toContain("not a review");
  });
});

describe("the real MCP server with the launcher's unresolved placeholder", () => {
  it("fails closed as a configuration error for both tools and writes no decision", async () => {
    const before = process.env["OPENAI_API_KEY"];
    process.env["OPENAI_API_KEY"] = "${OPENAI_API_KEY}";
    const realFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = (async () => {
      requests += 1;
      throw new Error("no network in tests");
    }) as typeof fetch;
    try {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      const server = createServer();
      const client = new Client({ name: "test", version: "0" });
      await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
      expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(["review_gate", "reviewer_health"]);
      for (const [name, args] of [["review_gate", reviewInput()], ["reviewer_health", {}]] as const) {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({ category: "CONFIGURATION" });
      }
      await client.close();
    } finally {
      globalThis.fetch = realFetch;
      if (before === undefined) delete process.env["OPENAI_API_KEY"];
      else process.env["OPENAI_API_KEY"] = before;
    }
    expect(requests).toBe(0);
    expect(readAllDecisions()).toHaveLength(0);
  });
});
