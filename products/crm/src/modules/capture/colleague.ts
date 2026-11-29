import { eq, sql as dsql } from "drizzle-orm";
import { allowedEmailDomains } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { brands, users } from "@/db/schema";

/**
 * One of us: a Workspace domain we sign in with, any Fennec user's address, or
 * a brand's signatory — the person every NDA is bound to on our side, whose
 * address is free text per brand and need not be on our domain or a user.
 *
 * Takes a normalised address. Shared by the document-view receiver (play 15)
 * and the SOW stamp (play 18), which both have to tell our countersignatory
 * apart from the client.
 */
export async function isColleague(tx: DbOrTx, email: string): Promise<boolean> {
  if (allowedEmailDomains().includes(email.split("@")[1] ?? "")) return true;
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (user) return true;
  const [signatory] = await tx
    .select({ id: brands.id })
    .from(brands)
    .where(dsql`lower(trim(${brands.signatoryEmail})) = ${email}`)
    .limit(1);
  return Boolean(signatory);
}
