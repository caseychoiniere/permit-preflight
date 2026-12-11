/**
 * The county assessor's recorded present use of a parcel, from the same King County property-information layer parcel lookup already uses. Property
 * Intelligence only retrieves and describes (BR-3.3); what a use means for a report is decided in property-potential/present-use.ts.
 */

import { z } from "zod";
import { fetchLayerWithTimeout } from "./seattle-eca.js";
import { EvidenceQuality, SourceRecordNotFoundError } from "./types.js";
import type { FactRetriever } from "./assemble.js";

const PROPERTY_INFO_QUERY_URL = "https://gismaps.kingcounty.gov/arcgis/rest/services/Property/KingCo_PropertyInfo/MapServer/2/query";
const TIMEOUT_MS = 8000;

export interface PresentUseFactValue {
  /** The assessor's property type code: R residential, C commercial, K condominium; null when the record has none. */
  propertyType: string | null;
  /** The assessor's present-use description, e.g. "Single Family(Res Use/Zone)"; null when the record has none. */
  presentUse: string | null;
}

const ResponseSchema = z.object({ features: z.array(z.object({ attributes: z.object({ PROPTYPE: z.string().nullable().optional(), PREUSE_DESC: z.string().nullable().optional() }) })) });

export async function fetchPresentUse(parcelId: string, timeoutMs: number = TIMEOUT_MS): Promise<PresentUseFactValue> {
  const params = new URLSearchParams({ f: "json", where: `PIN='${parcelId.replace(/'/g, "''")}'`, outFields: "PROPTYPE,PREUSE_DESC", returnGeometry: "false" });
  const response = await fetchLayerWithTimeout(`${PROPERTY_INFO_QUERY_URL}?${params.toString()}`, timeoutMs);
  if (!response.ok) throw new Error(`King County property information request failed: ${response.status} ${response.statusText}`);
  const parsed = ResponseSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("King County property information response failed shape validation.");
  if (parsed.data.features.length === 0) throw new SourceRecordNotFoundError("King County has no property record for this parcel.");
  // Compared and classified on the same normalized label (ends trimmed, internal runs of whitespace collapsed): two records that differ only in spacing agree.
  const clean = (v: string | null | undefined) => v?.trim().replace(/\s+/g, " ") || null;
  const records = parsed.data.features.map((f) => ({ propertyType: clean(f.attributes.PROPTYPE), presentUse: clean(f.attributes.PREUSE_DESC) }));
  // Which record comes first must never decide eligibility: several records for one parcel are accepted only when they agree.
  const [first, ...rest] = records;
  if (rest.some((r) => r.propertyType !== first!.propertyType || r.presentUse !== first!.presentUse)) throw new Error("King County returned conflicting property records for this parcel.");
  return first!;
}

export function createKingCountyPresentUseRetriever(timeoutMs: number = TIMEOUT_MS): FactRetriever<PresentUseFactValue> {
  return {
    factType: "county-present-use",
    sourceAgency: "King County Assessor",
    dataset: "KingCo_PropertyInfo",
    evidenceQuality: EvidenceQuality.AUTHORITATIVE,
    retrieve: (parcel) => fetchPresentUse(parcel.parcelId, timeoutMs),
  };
}
