/**
 * Report-level product events that need the report's project type, which is looked up from the screening request (never the parcel). Best-effort, never throws
 * (see events.ts).
 */
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { screeningRequests } from "../db/schema.js";
import { recordProductEvent } from "./events.js";

export async function recordReportPdfDownloaded(db: Db, screeningRequestId: string): Promise<void> {
  try {
    const [row] = await db.select({ projectType: screeningRequests.projectType }).from(screeningRequests).where(eq(screeningRequests.id, screeningRequestId));
    await recordProductEvent(db, { event: "report_pdf_downloaded", projectType: row?.projectType ?? null });
  } catch {
    /* analytics never affects the download */
  }
}
