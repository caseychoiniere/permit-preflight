import { describe, expect, it } from "vitest";
import { inspectCredential, resolveCredential } from "../src/credentials.js";
import { ReviewFailedError } from "../src/failures.js";

const env = (value?: string) => (value === undefined ? {} : { OPENAI_API_KEY: value }) as NodeJS.ProcessEnv;
const noKeychain = () => undefined;

function failure(run: () => unknown): ReviewFailedError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ReviewFailedError);
    return error as ReviewFailedError;
  }
  throw new Error("expected a failure");
}

describe("inspectCredential", () => {
  it.each([
    [undefined, "MISSING"],
    ["", "EMPTY"],
    ["   ", "EMPTY"],
    ["${OPENAI_API_KEY}", "PLACEHOLDER"],
    ["${OPENAI_API_KEY:-}", "PLACEHOLDER"],
    ["$OPENAI_API_KEY", "PLACEHOLDER"],
    ["<your key>", "PLACEHOLDER"],
    ["sk-your-key-here", "PLACEHOLDER"],
    ["sk-...", "PLACEHOLDER"],
    ["sk-proj-****abcd", "PLACEHOLDER"],
    ["changeme", "PLACEHOLDER"],
    ["undefined", "PLACEHOLDER"],
    ['"sk-abcdefgh12345"', "MALFORMED"],
    ["sk-abc def", "MALFORMED"],
    ["OPENAI_API_KEY=sk-abcdefgh12345", "MALFORMED"],
    ["abcdefgh12345", "MALFORMED"],
  ])("rejects %j as %s", (raw, problem) => {
    expect(inspectCredential(raw as string | undefined)).toEqual({ ok: false, problem });
  });

  it("accepts a key-shaped value, trimming surrounding whitespace", () => {
    expect(inspectCredential(" sk-proj-AbC_123-xyz\n")).toEqual({ ok: true, key: "sk-proj-AbC_123-xyz" });
  });
});

describe("resolveCredential", () => {
  it("uses the environment first and does not consult the Keychain", () => {
    let consulted = false;
    const result = resolveCredential(env("sk-from-environment"), () => {
      consulted = true;
      return "sk-from-keychain";
    });
    expect(result).toEqual({ key: "sk-from-environment", source: "environment" });
    expect(consulted).toBe(false);
  });

  it.each([undefined, "", "${OPENAI_API_KEY}"])("falls back to the Keychain when the environment value is %j", (value) => {
    expect(resolveCredential(env(value), () => "sk-from-keychain")).toEqual({ key: "sk-from-keychain", source: "keychain" });
  });

  it("names the unresolved placeholder as a configuration failure without echoing any value", () => {
    const error = failure(() => resolveCredential(env("${OPENAI_API_KEY}"), noKeychain));
    expect(error.category).toBe("CONFIGURATION");
    expect(error.message).toContain("unresolved placeholder");
    expect(error.message).toContain("aidlc-reviewer-openai");
    expect(error.message).toContain("not an approval");
  });

  it("does not quietly replace a malformed environment value, and never repeats it", () => {
    const error = failure(() => resolveCredential(env("secret-value-123 456"), () => "sk-from-keychain"));
    expect(error.category).toBe("CONFIGURATION");
    expect(error.message).not.toContain("secret-value-123");
  });

  it("rejects an unusable Keychain value", () => {
    const error = failure(() => resolveCredential(env(undefined), () => "not a key"));
    expect(error.category).toBe("CONFIGURATION");
    expect(error.message).not.toContain("not a key,");
  });
});
