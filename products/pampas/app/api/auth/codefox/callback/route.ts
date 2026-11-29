import { foldSignInRoleFromAdmin } from "@/lib/access/people-from-admin";
import { auth } from "@/lib/auth/kit";
import { findOrCreateSsoUser } from "@/lib/auth/sso";
import { db } from "@/lib/db/client";

/**
 * Where Codefox Admin sends the browser back after authenticating the person.
 *
 * `orgId` in the claims is authoritative, but Pampas has no per-org tables, so
 * it is not used to scope anything here; email + name provision the `users` row
 * exactly as the legacy Google path did.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // The leg (state, redeem, replay, the link report, the feed fold) is the kit's; what is Pampas' is
  // which of its users the claims become.
  return auth.codefoxCallback(request, async (claims) => {
    // Pampas has no deactivation switch. Provisioning refuses only before first
    // boot, anybody but SEED_OWNER_EMAIL: `setup_required`, and nobody is made.
    // While Admin manages people (PEOPLE_MANAGED_BY=admin), the role it granted
    // becomes the row's, new or not (the last admin is kept, and logged).
    const user = await findOrCreateSsoUser(db, { email: claims.email, name: claims.name });
    if ("id" in user) await foldSignInRoleFromAdmin(user.id, claims.app_role);
    return user;
  });
}
