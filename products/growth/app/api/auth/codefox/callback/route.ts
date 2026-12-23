import { foldSignInRoleFromAdmin } from "@/lib/access/people-from-admin";
import { auth } from "@/lib/auth/kit";
import { findOrCreateSsoUser } from "@/lib/auth/sso";
import { getDb } from "@/lib/db/client";

/**
 * Growth's own part is which account the claims become (`findOrCreateSsoUser`: the first of them makes
 * `SEED_OWNER_EMAIL` the manager; an agent's address never) and, while Admin manages people, the level Admin
 * granted.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return auth.codefoxCallback(request, async (claims) => {
    const user = await findOrCreateSsoUser(getDb(), { email: claims.email, name: claims.name, admitted: true });
    if ("id" in user) await foldSignInRoleFromAdmin(user.id, claims.app_role);
    return user;
  });
}
