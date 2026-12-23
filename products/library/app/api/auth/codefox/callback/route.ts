import { auth } from "@/lib/auth/kit";
import { findOrCreateSsoUser } from "@/lib/auth/provision";
import { getDb } from "@/lib/db/client";
import { foldSignIn } from "@/lib/people/from-admin";

/**
 * Library's part is which person the claims become: Admin's `app_user_id` first, then the address, in the
 * organisation the assertion names. The first sign-in, whoever's it is, makes `SEED_OWNER_EMAIL` the
 * admin.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return auth.codefoxCallback(request, async (claims) => {
    const user = await findOrCreateSsoUser(getDb(), { email: claims.email, name: claims.name, appUserId: claims.app_user_id, orgId: claims.orgId, admitted: true });
    if ("refuse" in user) return user;
    // Codefox is never a way round the switch.
    if (user.deactivatedAt) return null;
    await foldSignIn(getDb(), user.id, claims.app_role);
    return user;
  });
}
