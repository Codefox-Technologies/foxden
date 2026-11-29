import { inArray } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companyAliases } from "@/db/schema";

/**
 * Each listed company's curated aliases beside its row. The
 * client-material importer (`scripts/import-client-material.ts`) matches a
 * folder named "big-blue" to the company an admin aliased "Big Blue", and as
 * an MCP client it has no other read that says what the aliases are. One
 * query for the page, never one per company; the stored, normalised alias is
 * what is returned.
 */
export async function withAliases<T extends { company: { id: string } }>(db: DbOrTx, rows: T[]): Promise<Array<T & { aliases: string[] }>> {
  if (rows.length === 0) return [];
  const found = await db
    .select({ companyId: companyAliases.companyId, alias: companyAliases.alias })
    .from(companyAliases)
    .where(inArray(companyAliases.companyId, rows.map((r) => r.company.id)));
  const byCompany = new Map<string, string[]>();
  for (const { companyId, alias } of found) byCompany.set(companyId, [...(byCompany.get(companyId) ?? []), alias]);
  return rows.map((r) => ({ ...r, aliases: (byCompany.get(r.company.id) ?? []).sort() }));
}
