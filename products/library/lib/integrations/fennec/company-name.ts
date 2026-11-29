import { and, eq } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db/client";
import { fennecCompanies } from "@/lib/db/schema";

/**
 * A Fennec company's name as Fennec last gave it (`fennec_companies`, kept by ./client-spaces.ts), or null for a
 * company Fennec has not named here: a space linked by hand before any event about its company arrived. What a
 * screen says in place of the company's id, which is Fennec's own reference and means nothing to a person.
 */
export async function fennecCompanyName(db: Db | Tx, organisationId: string, companyId: string): Promise<string | null> {
  const [row] = await db
    .select({ name: fennecCompanies.name })
    .from(fennecCompanies)
    .where(and(eq(fennecCompanies.organisationId, organisationId), eq(fennecCompanies.companyId, companyId)));
  return row?.name ?? null;
}
