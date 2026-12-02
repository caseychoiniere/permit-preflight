import { describe, expect, it } from "vitest";
import { describeUnderlyingError, isTransientReadError, withReadRetry } from "../src/db/read-retry.js";

/** The shapes the driver and the query builder actually produce: a "Failed query" wrapper around the driver's error. */
function queryError(cause: object): Error {
  return Object.assign(new Error("Failed query: SELECT ST_Distance(...)\nparams: timeout,network"), { cause });
}
const dropped = () => queryError(new Error("Error connecting to database: TypeError: fetch failed"));
const badGateway = () => queryError(new Error("Server error (HTTP status 502): bad gateway"));
const sqlError = () => queryError(Object.assign(new Error("parse error - invalid geometry"), { code: "XX000" }));

describe("read retry", () => {
  it("recognizes transport and momentary server failures, and never a SQL or request error", () => {
    expect(isTransientReadError(dropped())).toBe(true);
    expect(isTransientReadError(badGateway())).toBe(true);
    expect(isTransientReadError(queryError(Object.assign(new Error("too many connections"), { code: "53300" })))).toBe(true);
    expect(isTransientReadError(sqlError())).toBe(false);
    expect(isTransientReadError(queryError(new Error("Server error (HTTP status 401): unauthorized")))).toBe(false);
    // Words in the wrapped SQL text or its parameters are not evidence of a transport failure.
    expect(isTransientReadError(new Error("Failed query: SELECT 'fetch failed'"))).toBe(false);
  });

  it("returns the answer of a later attempt", async () => {
    let calls = 0;
    const retried: number[] = [];
    const result = await withReadRetry(async () => {
      calls += 1;
      if (calls < 3) throw dropped();
      return "ok";
    }, [0, 0], (_error, attempt) => retried.push(attempt));
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(retried).toEqual([1, 2]);
  });

  it("is bounded, and a persistent failure still fails with the original error", async () => {
    let calls = 0;
    const error = dropped();
    await expect(withReadRetry(async () => { calls += 1; throw error; }, [0, 0])).rejects.toBe(error);
    expect(calls).toBe(3);
  });

  it("does not retry a SQL error", async () => {
    let calls = 0;
    await expect(withReadRetry(async () => { calls += 1; throw sqlError(); }, [0, 0])).rejects.toThrow("Failed query");
    expect(calls).toBe(1);
  });

  it("keeps the underlying reason a wrapped error would otherwise hide", () => {
    expect(describeUnderlyingError(dropped())).toContain("fetch failed");
    expect(describeUnderlyingError(new Error("plain"))).toBeUndefined();
  });
});
