/**
 * Where the reviewer's credential comes from, and whether what was found is usable at all. A value that is missing, empty, an unresolved placeholder (for example the literal
 * text `${OPENAI_API_KEY}` that a launcher passes through when the variable is not set) or not shaped like a key is rejected HERE, before any client is built or request made.
 *
 * Sources, in order:
 *   1. the OPENAI_API_KEY environment variable (what .mcp.json passes through);
 *   2. on macOS, the login Keychain item "aidlc-reviewer-openai" - encrypted, outside the repository, and it survives restarts, unlike a variable set with `launchctl setenv`.
 * An environment value that is present but malformed is an error rather than a reason to quietly use something else. No value is ever returned in a message or logged.
 */

import { execFileSync } from "node:child_process";
import { ReviewFailedError } from "./failures.js";

export const KEYCHAIN_SERVICE = "aidlc-reviewer-openai";

export type CredentialProblem = "MISSING" | "EMPTY" | "PLACEHOLDER" | "MALFORMED";
export type CredentialSource = "environment" | "keychain";

const KNOWN_PLACEHOLDERS = new Set(["sk-your-key-here", "your-api-key", "your_api_key", "changeme", "replace-me", "todo", "none", "null", "undefined"]);

export function inspectCredential(raw: string | undefined): { ok: true; key: string } | { ok: false; problem: CredentialProblem } {
  if (raw === undefined) return { ok: false, problem: "MISSING" };
  const value = raw.trim();
  if (value === "") return { ok: false, problem: "EMPTY" };
  // ${VAR}, ${VAR:-}, $VAR, <your key>, "sk-...", masked or example values.
  if (/\$\{[^}]*\}?|^\$[A-Za-z_][A-Za-z0-9_]*$|^<[^>]*>$|\.\.\.|\*{2,}|your[-_ ]?key/i.test(value) || KNOWN_PLACEHOLDERS.has(value.toLowerCase())) return { ok: false, problem: "PLACEHOLDER" };
  if (!/^sk-[A-Za-z0-9_-]{5,}$/.test(value)) return { ok: false, problem: "MALFORMED" };
  return { ok: true, key: value };
}

const PROBLEM_TEXT: Record<CredentialProblem, string> = {
  MISSING: "is not set",
  EMPTY: "is empty",
  PLACEHOLDER: "is an unresolved placeholder, not a key (the variable it names was not set where the reviewer was launched)",
  MALFORMED: "is not shaped like an API key (expected a value starting with sk-, with no spaces or quotes)",
};

/** The Keychain value, or undefined when there is no such item (or not on macOS). */
export function readMacKeychain(): string | undefined {
  if (process.platform !== "darwin" || process.env["AIDLC_REVIEWER_DISABLE_KEYCHAIN"] === "1") return undefined;
  try {
    return execFileSync("/usr/bin/security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).replace(/\n$/, "");
  } catch {
    return undefined;
  }
}

export interface ResolvedCredential {
  key: string;
  source: CredentialSource;
}

export function resolveCredential(env: NodeJS.ProcessEnv = process.env, readKeychain: () => string | undefined = readMacKeychain): ResolvedCredential {
  const fromEnv = inspectCredential(env["OPENAI_API_KEY"]);
  if (fromEnv.ok) return { key: fromEnv.key, source: "environment" };
  if (fromEnv.problem === "MALFORMED") {
    throw new ReviewFailedError(`OPENAI_API_KEY ${PROBLEM_TEXT.MALFORMED}. The reviewer cannot run. This is a fail-closed error, not an approval.`, "CONFIGURATION");
  }
  const stored = readKeychain();
  const fromKeychain = inspectCredential(stored);
  if (fromKeychain.ok) return { key: fromKeychain.key, source: "keychain" };
  const keychainText = fromKeychain.problem === "MISSING" ? `and there is no macOS Keychain item "${KEYCHAIN_SERVICE}"` : `and the macOS Keychain item "${KEYCHAIN_SERVICE}" ${PROBLEM_TEXT[fromKeychain.problem]}`;
  throw new ReviewFailedError(`OPENAI_API_KEY ${PROBLEM_TEXT[fromEnv.problem]}, ${keychainText}. The reviewer cannot run. This is a fail-closed error, not an approval.`, "CONFIGURATION");
}
