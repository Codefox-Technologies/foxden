import { isNotNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import type { companies, contacts, leads, partnerLeads, partners } from "@/db/schema";

type RegionTable = typeof leads | typeof contacts | typeof companies | typeof partnerLeads | typeof partners;

/** The values come from the list's own table, because the filter matches that table's own column. */
export async function listRegions(db: DbOrTx, table: RegionTable): Promise<string[]> {
  const rows = await db.selectDistinct({ location: table.location }).from(table).where(isNotNull(table.location));
  const set = new Set<string>();
  for (const r of rows) {
    const v = (r.location ?? "").trim();
    if (v) set.add(v);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}
