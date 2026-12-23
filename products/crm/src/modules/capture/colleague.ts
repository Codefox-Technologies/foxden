import { eq, sql as dsql } from "drizzle-orm";
import { allowedEmailDomains } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { brands, users } from "@/db/schema";

/**
 * A domain we sign in with, any Fennec user's address, or a brand's signatory, whose address need not be
 * either. Takes a normalised address.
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
