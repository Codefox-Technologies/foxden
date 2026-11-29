import { foldSignInRoleFromAdmin } from "@/lib/access/people-from-admin";
import { auth } from "@/lib/auth/kit";
import { findOrCreateSsoUser, refreshGuestName } from "@/lib/auth/sso";
import { db } from "@/lib/db/client";
import { playgroundOn } from "@/lib/playground";
import { seedPlaygroundCorsac } from "@/lib/playground-seed";

/**
 * Where Codefox Admin sends the browser back after authenticating the person.
 * Before first boot it admits only `SEED_OWNER_EMAIL`, who becomes the admin
 * (`findOrCreateSsoUser`); anybody else lands on `/login?error=setup_required`.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // The leg (state, redeem, replay, the link report, the feed fold) is the kit's; what is Corsac's is
  // which of its users the claims become.
  return auth.codefoxCallback(request, async (claims) => {
    const found = await findOrCreateSsoUser(db, { email: claims.email, name: claims.name });
    // Before first boot, anybody but SEED_OWNER_EMAIL: `setup_required`, and nobody is made.
    if ("refuse" in found) return found;
    // Playground: a guest's stored name follows the assertion (a row from before it carried a name holds the address prefix).
    const user = playgroundOn() ? await refreshGuestName(db, found, claims.name) : found;
    // A deactivated account is refused: SSO must not be a way around the
    // switch (0010); the login page reads `account_disabled` as `refused`.
    if (user.deactivatedAt) return null;
    // Playground: a desk that looks lived in, in their own space (lib/playground-seed.ts). Every
    // sign-in asks and the seed answers once, so a visitor from before the samples gets them too.
    if (playgroundOn()) {
      await seedPlaygroundCorsac(db, user.id).catch((e) => console.warn("[playground] seeding the sample documents failed", e));
    }
    // While Admin manages people (PEOPLE_MANAGED_BY=admin), the role it granted becomes the row's, new or not.
    await foldSignInRoleFromAdmin(db, user.id, claims.app_role);
    return user;
  });
}
