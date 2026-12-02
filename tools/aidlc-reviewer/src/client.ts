/** The one place the real provider client is built, so the review and the smoke test are configured identically. */

import OpenAI from "openai";
import type { ReviewClient } from "./review.js";

export function createProviderClient(apiKey: string): ReviewClient {
  // A high-effort review of a large change can take many minutes; one retry covers a dropped connection without hiding a persistent failure.
  return new OpenAI({ apiKey, timeout: 20 * 60 * 1000, maxRetries: 1 }) as unknown as ReviewClient;
}
