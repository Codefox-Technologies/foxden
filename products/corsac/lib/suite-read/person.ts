import type { AccessDecision } from "@codefox/shared/contracts/feed-runtime.ts";
import { eq } from "drizzle-orm";
import { decideAccess } from "@/lib/access/feed";
import type { User } from "@/lib/auth/bootstrap";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * Resolved strictly by `app_user_id`, never by email. Null, which reads as "sees nothing", when they are
 * switched off here or Admin's access feed denies them. The whole row, because the ladder needs the role and
 * the share arm the address.
 */
export async function suiteReader(
  dbx: DbOrTx,
  appUserId: string,
  decide: (userId: string) => Promise<Pick<AccessDecision, "allow">> = decideAccess,
): Promise<User | null> {
  const [user] = await dbx.select().from(users).where(eq(users.id, appUserId)).limit(1);
  if (!user || user.deactivatedAt) return null;
  if (!(await decide(user.id)).allow) return null;
  return user;
}
