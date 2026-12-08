import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkReviewerHealth } from "../src/health.js";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("npm run smoke", () => {
  // Run the way a person runs it, from the package directory: it must still find the repository's reviewer instructions.
  it("finds the repository from the package directory (offline, fake key, Keychain disabled)", () => {
    const env: NodeJS.ProcessEnv = { ...process.env, OPENAI_API_KEY: "sk-test-offline-key", AIDLC_REVIEWER_DISABLE_KEYCHAIN: "1" };
    delete env["AIDLC_REVIEWER_REPO_ROOT"];
    const out = execFileSync("npm", ["run", "--silent", "smoke", "--", "--offline"], { cwd: packageDir, env, encoding: "utf8" });
    expect(out).toContain("CONFIGURED");
    expect(out).not.toContain("sk-test-offline-key");
  }, 60_000);
});

describe("a truncated Keychain value", () => {
  const rejected = () => ({ responses: { create: async () => { throw Object.assign(new Error("401 Incorrect API key provided"), { status: 401 }); } } });
  const stored = (length: number) => () => "sk-" + "a".repeat(length - 3);

  it("is named when a rejected Keychain key is exactly 128 characters, without echoing it", async () => {
    const report = await checkReviewerHealth({ live: true }, { env: {}, readKeychain: stored(128), createClient: rejected });
    expect(report).toMatchObject({ available: false, category: "AUTHENTICATION" });
    expect(report.detail).toContain("exactly 128 characters");
    expect(JSON.stringify(report)).not.toContain("aaaaaaaa");
  });

  it("is not suggested for a rejected key of another length", async () => {
    const report = await checkReviewerHealth({ live: true }, { env: {}, readKeychain: stored(164), createClient: rejected });
    expect(report.detail).not.toContain("128");
  });
});
