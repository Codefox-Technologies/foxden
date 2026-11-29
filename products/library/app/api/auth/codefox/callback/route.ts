import { auth } from "@/lib/auth/kit";
import { findOrCreateSsoUser } from "@/lib/auth/provision";
import { getDb } from "@/lib/db/client";
import { foldSignIn } from "@/lib/people/from-admin";

/**
 * Where Foxden Admin sends the browser back. The leg (state, redeem, replay, the link report, the
 * feed fold) is the kit's; Library's part is which person the claims become: Admin's `app_user_id`
 * first, then the address, in the organisation the assertion names. Before first boot only
 * `SEED_OWNER_EMAIL` gets in, and comes out the admin.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return auth.codefoxCallback(request, async (claims) => {
    const user = await findOrCreateSsoUser(getDb(), { email: claims.email, name: claims.name, appUserId: claims.app_user_id, orgId: claims.orgId });
    if ("refuse" in user) return user;
    // Codefox is never a way round the switch.
    if (user.deactivatedAt) return null;
    // While Admin manages people (PEOPLE_MANAGED_BY=admin), the role it granted becomes the row's, new or not.
    await foldSignIn(getDb(), user.id, claims.app_role);
    return user;
  });
}
