import { foldCodefoxSignIn } from "@/lib/admin/people-from-admin";
import { auth } from "@/lib/auth/kit";
import { findOrCreateSsoUser } from "@/lib/auth/sso";
import { db } from "@/lib/db/client";

/**
 * Admin has already refused anyone without a live `cape` grant, so reaching here is admission; Cape decides which of its users
 * the person is, matched by email. A granted person with no account gets one as an agent. Their role stays Cape's, except with
 * `PEOPLE_MANAGED_BY=admin`. On first boot, a sign-in is refused `setup_required` while no `SEED_OWNER_EMAIL` is named.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return auth.codefoxCallback(request, async (claims) => {
    const user = await findOrCreateSsoUser(db, { email: claims.email, name: claims.name, admitted: true });
    if ("refuse" in user) return user;
    // A deactivated account is refused: SSO must not be a way around the switch, the same rule the password form applies.
    if (user.deactivatedAt) return null;
    // With PEOPLE_MANAGED_BY=admin, the role Foxden Admin granted becomes the row's, new or not.
    await foldCodefoxSignIn(user.id, claims.app_role);
    return user;
  });
}
