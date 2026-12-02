/**
 * A bounded retry for READ-ONLY queries over the stateless HTTP driver. A single dropped request or provider 5xx during a spatial calculation used to fail the whole report
 * job, which for a paid order means no report and a refund (found 2026-12-01: one ST_Distance call failed once and succeeded 300 times when replayed).
 * Never use this for a write: a request whose answer was lost may still have been applied. A SQL error is never retried - it would only fail again.
 */

const TRANSIENT_MESSAGE = /error connecting to database|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|EPIPE|socket hang up|other side closed|terminated unexpectedly|server error \(http status (429|5\d\d)\)/i;
/** SQLSTATE classes that describe the connection or the server's momentary state, not the statement. */
const TRANSIENT_SQLSTATE = /^(08|53|57P|40001|40P01)/;

type ErrorLike = { message?: unknown; code?: unknown; cause?: unknown; sourceError?: unknown };

function chain(error: unknown): ErrorLike[] {
  const seen: ErrorLike[] = [];
  let next: unknown = error;
  while (typeof next === "object" && next !== null && seen.length < 6 && !seen.includes(next as ErrorLike)) {
    seen.push(next as ErrorLike);
    next = (next as ErrorLike).cause ?? (next as ErrorLike).sourceError;
  }
  return seen;
}

export function isTransientReadError(error: unknown): boolean {
  const errors = chain(error);
  const sqlState = errors.map((e) => e.code).find((c): c is string => typeof c === "string" && /^[0-9A-Z]{5}$/.test(c));
  if (sqlState) return TRANSIENT_SQLSTATE.test(sqlState);
  // The outermost wrapper repeats the SQL text and parameters; only the underlying errors say what happened.
  return errors.some((e) => typeof e.message === "string" && !e.message.startsWith("Failed query:") && TRANSIENT_MESSAGE.test(e.message));
}

/** The underlying reason behind a wrapped query error (the wrapper alone says only which query failed). */
export function describeUnderlyingError(error: unknown): string | undefined {
  const underlying = chain(error).slice(1).map((e) => (typeof e.message === "string" ? e.message : "")).filter((m) => m !== "");
  return underlying.length > 0 ? underlying.join(" <- ").slice(0, 500) : undefined;
}

export const READ_RETRY_DELAYS_MS = [250, 1000];

export async function withReadRetry<T>(read: () => Promise<T>, delaysMs: readonly number[] = READ_RETRY_DELAYS_MS, onRetry?: (error: unknown, attempt: number) => void): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read();
    } catch (error) {
      const delay = delaysMs[attempt];
      if (delay === undefined || !isTransientReadError(error)) throw error;
      onRetry?.(error, attempt + 1);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
