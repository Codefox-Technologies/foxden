import type { AccessDecision } from "@codefox/shared/contracts/feed-runtime.ts";
import { eq } from "drizzle-orm";
import { decideAccess } from "@/lib/access/feed";
import type { User } from "@/lib/auth/bootstrap";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * The person a reader-bound token names, as Corsac's own dashboard knows them:
 * the whole user row, so the ladder sees their role and the share arm their
 * address. Resolved strictly by `app_user_id`, never by email, and refused
 * (null, which reads as "sees nothing") when they are switched off here or
 * Codefox Admin's access feed denies them. An agent is resolved exactly as a
 * person is.
 *
 * The suite MCP token's path (`lib/mcp/suite-auth.ts`) loads neither role nor
 * email and skips `decideAccess`; this one does neither.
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
