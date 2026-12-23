import { and, eq, isNull, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/db/client";
import { users } from "@/db/schema";
import { decideAccess } from "@/modules/access/feed";

/**
 * The person a reader-bound token names, resolved as the MCP gateway's token is: by `app_user_id`, never
 * by email, not switched off here, and let in by Admin's access decision. The token itself is verified by
 * `answerSuiteRead`. Any refusal is null, which the route answers as `unauthorized`, so Library never
 * learns why.
 */

export interface Reader {
  userId: string;
  /** Fennec's own role: what the confidential-document setting reads. */
  role: string;
}

/** Null: unknown here, switched off, or denied by Admin's access decision. */
export async function readerOf(appUserId: string): Promise<Reader | null> {
  const [user] = await db.select({ id: users.id, role: users.role, disabledAt: users.disabledAt }).from(users).where(eq(users.id, appUserId)).limit(1);
  if (!user || user.disabledAt) return null;
  if (!(await decideAccess(user.id)).allow) return null;
  return { userId: user.id, role: user.role };
}

/**
 * For a person another app names by address: known, not switched off, and let in by Admin's access
 * decision.
 */
export async function mayReadByEmail(tx: DbOrTx, email: string): Promise<boolean> {
  const [user] = await tx.select({ id: users.id }).from(users).where(and(sql`lower(${users.email}) = ${email.toLowerCase()}`, isNull(users.disabledAt))).limit(1);
  return user ? (await decideAccess(user.id)).allow : false;
}
