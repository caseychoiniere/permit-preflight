/**
 * Product analytics: privacy by construction. An event is a name plus three coarse dimensions from fixed lists; there is nowhere to put an address, parcel id, email,
 * order id, IP address or user agent; writes never throw; the table can never grow a column that could hold personal data without this test failing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { ANALYTICS_BUDGET_MS, PRODUCT_EVENT_NAMES, coverageFromEligibility, recordProductEvent, recordProductEventInTransaction, sanitizeProductEvent, zoneFamilyFromLabels } from "../../src/analytics/events.js";
import { productEvents } from "../../src/db/schema.js";
import { logger } from "../../src/shared/logger.js";

describe("the privacy invariant", () => {
  it("[hard invariant] product_events has exactly these columns - none can hold an address, parcel id, email, order id, IP address or user agent", () => {
    expect(Object.keys(getTableColumns(productEvents)).sort()).toEqual(["coverage", "event", "id", "occurredAt", "projectType", "zoneFamily"]);
  });
  it("every event the founder asked for exists, and nothing else is accepted", () => {
    for (const e of ["parcel_search", "parcel_found", "project_type_selected", "property_potential_started", "checkout_started", "checkout_completed", "report_ready", "report_pdf_downloaded"]) expect(PRODUCT_EVENT_NAMES).toContain(e);
    expect(PRODUCT_EVENT_NAMES).toHaveLength(8);
    expect(sanitizeProductEvent({ event: "page_view" as never })).toBeUndefined();
    expect(sanitizeProductEvent({ event: undefined as never })).toBeUndefined();
  });
  it("dimension values outside the fixed lists are dropped, never stored: an address or email smuggled into a dimension does not survive", () => {
    const e = sanitizeProductEvent({ event: "parcel_found", projectType: "123 Main St, Seattle", zoneFamily: "casey@example.com", coverage: "supported" });
    expect(e).toEqual({ event: "parcel_found", projectType: null, zoneFamily: null, coverage: "supported" });
    expect(JSON.stringify(sanitizeProductEvent({ event: "checkout_started", projectType: "adu", zoneFamily: "LR", coverage: "unsupported", ...({ parcelId: "3298700485", email: "a@b.c", ip: "1.2.3.4" } as object) }))).not.toMatch(/3298700485|a@b\.c|1\.2\.3\.4/);
  });
  it("valid dimensions pass through", () => {
    expect(sanitizeProductEvent({ event: "checkout_started", projectType: "property-potential", zoneFamily: "MIXED", coverage: "not_applicable" })).toEqual({ event: "checkout_started", projectType: "property-potential", zoneFamily: "MIXED", coverage: "not_applicable" });
  });
});

describe("normalization", () => {
  it("zoning designations normalize to a family; a split lot across families is MIXED; nothing known is null", () => {
    expect(zoneFamilyFromLabels(["LR1 (M)"])).toBe("LR");
    expect(zoneFamilyFromLabels(["NR", "NR"])).toBe("NR");
    expect(zoneFamilyFromLabels(["NC2-40 (M)"])).toBe("NC");
    expect(zoneFamilyFromLabels(["NR", "LR2"])).toBe("MIXED");
    expect(zoneFamilyFromLabels([])).toBeNull();
  });
  it("eligibility maps to supported / unsupported / not_applicable / unresolved", () => {
    expect(coverageFromEligibility({ eligible: true, zoneLabels: [], coveredClaims: [], unresolvedNotes: [] })).toBe("supported");
    const no = (code: "ZONE_NOT_YET_SUPPORTED" | "NOT_APPLICABLE_TO_ZONE" | "ZONING_UNAVAILABLE" | "ZONING_UNRESOLVED") => ({ eligible: false as const, code, message: "", zoneLabels: [], missingClaims: [], retryable: false });
    expect(coverageFromEligibility(no("ZONE_NOT_YET_SUPPORTED"))).toBe("unsupported");
    expect(coverageFromEligibility(no("NOT_APPLICABLE_TO_ZONE"))).toBe("not_applicable");
    expect(coverageFromEligibility(no("ZONING_UNAVAILABLE"))).toBe("unresolved");
    expect(coverageFromEligibility(no("ZONING_UNRESOLVED"))).toBe("unresolved");
  });
});

describe("analytics can never affect a customer flow", () => {
  it("a failing write is swallowed and logged without its details", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const db = { insert: () => ({ values: () => Promise.reject(new Error("connection reset")) }) };
    await expect(recordProductEvent(db as never, { event: "parcel_search" })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith("PRODUCT_EVENT_FAILED", expect.objectContaining({ event: "parcel_search" }));
    warn.mockRestore();
  });
  it("an invalid event is never sent to the database", async () => {
    const insert = vi.fn();
    await recordProductEvent({ insert } as never, { event: "nope" as never });
    expect(insert).not.toHaveBeenCalled();
  });
  it("inside a transaction a failing event rolls back only its own savepoint and the caller continues", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const tx = { transaction: async (fn: (t: unknown) => Promise<void>) => fn({ execute: async () => ({ rows: [{ lock: "0", statement: "0" }] }), insert: () => ({ values: () => Promise.reject(new Error("boom")) }) }) };
    await expect(recordProductEventInTransaction(tx as never, { event: "checkout_completed", projectType: "adu" })).resolves.toBeUndefined();
    warn.mockRestore();
  });
});

describe("analytics waits are bounded (review round 2)", () => {
  afterEach(() => vi.useRealTimers());

  it("a stalled write holds a customer flow for at most the budget, and is logged", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const db = { insert: () => ({ values: () => new Promise<void>(() => undefined) }) };
    let done = false;
    const call = recordProductEvent(db as never, { event: "parcel_search" }).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(ANALYTICS_BUDGET_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await call;
    expect(done).toBe(true);
    expect(warn).toHaveBeenCalledWith("PRODUCT_EVENT_FAILED", expect.objectContaining({ reason: "Timed out." }));
    warn.mockRestore();
  });

  it("a late failure after the budget does not become an unhandled rejection", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    let fail: (e: Error) => void = () => undefined;
    const db = { insert: () => ({ values: () => new Promise<void>((_, reject) => (fail = reject)) }) };
    const call = recordProductEvent(db as never, { event: "parcel_search" });
    await vi.advanceTimersByTimeAsync(ANALYTICS_BUDGET_MS + 1);
    await call;
    fail(new Error("late"));
    await vi.advanceTimersByTimeAsync(10);
    warn.mockRestore();
  });

  it("inside a transaction the insert is bracketed by the budget and the transaction's own settings are put back", async () => {
    const calls: string[] = [];
    const t = {
      execute: async (q: { queryChunks?: unknown[] }) => {
        const text = JSON.stringify(q);
        calls.push(/current_setting/.test(text) ? "read" : /set_config/.test(text) ? (/1000ms/.test(text) ? "bound" : "restore") : "other");
        return { rows: [{ lock: "5s", statement: "30s" }] };
      },
      insert: () => ({ values: async () => void calls.push("insert") }),
    };
    await recordProductEventInTransaction({ transaction: async (fn: (x: never) => Promise<void>) => fn(t as never) } as never, { event: "checkout_completed", projectType: "adu" });
    expect(calls).toEqual(["read", "bound", "insert", "restore"]);
  });
});
