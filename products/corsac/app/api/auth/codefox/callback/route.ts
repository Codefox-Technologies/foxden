import { foldSignInRoleFromAdmin } from "@/lib/access/people-from-admin";
import { auth } from "@/lib/auth/kit";
import { findOrCreateSsoUser, refreshGuestName } from "@/lib/auth/sso";
import { db } from "@/lib/db/client";
import { playgroundOn } from "@/lib/playground";
import { seedPlaygroundCorsac } from "@/lib/playground-seed";

/**
 * On first sign-in `SEED_OWNER_EMAIL` becomes the admin (`findOrCreateSsoUser`). With nobody named there, it
 * lands on `/login?error=setup_required`.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return auth.codefoxCallback(request, async (claims) => {
    const found = await findOrCreateSsoUser(db, { email: claims.email, name: claims.name, admitted: true });
    // An agent, or first boot with no owner named: nobody is made.
    if ("refuse" in found) return found;
    // A playground row made before the assertion carried a name holds the address prefix, so the stored name
    // follows the assertion.
    const user = playgroundOn() ? await refreshGuestName(db, found, claims.name) : found;
    // A deactivated account is refused: SSO must not be a way around the switch.
    if (user.deactivatedAt) return null;
    // Every sign-in asks and the seed answers once, so a visitor from before the samples gets them too.
    if (playgroundOn()) {
      await seedPlaygroundCorsac(db, user.id).catch((e) => console.warn("[playground] seeding the sample documents failed", e));
    }
    // While Admin manages people (PEOPLE_MANAGED_BY=admin), the role it granted becomes the row's, new or not.
    await foldSignInRoleFromAdmin(db, user.id, claims.app_role);
    return user;
  });
}
