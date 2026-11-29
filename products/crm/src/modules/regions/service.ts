import { isNotNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import type { companies, contacts, leads, partnerLeads, partners } from "@/db/schema";

type RegionTable = typeof leads | typeof contacts | typeof companies | typeof partnerLeads | typeof partners;

/**
 * Distinct, non-empty region (`location`) values of ONE list's own table, for
 * that list's Region dropdown. It used to merge all five tables, so the Leads
 * filter kept offering spellings that only lived on contacts or partners
 * (Bastian: "still showing all the other locations"). The filter matches
 * the list's own column, so its options come from that column too.
 */
export async function listRegions(db: DbOrTx, table: RegionTable): Promise<string[]> {
  const rows = await db.selectDistinct({ location: table.location }).from(table).where(isNotNull(table.location));
  const set = new Set<string>();
  for (const r of rows) {
    const v = (r.location ?? "").trim();
    if (v) set.add(v);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}
