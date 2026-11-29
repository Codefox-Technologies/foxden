import { foldCodefoxSignIn } from "@/lib/admin/people-from-admin";
import { auth } from "@/lib/auth/kit";
import { findOrCreateSsoUser } from "@/lib/auth/sso";
import { db } from "@/lib/db/client";

/**
 * Where Codefox Admin sends the browser back after authenticating the person.
 *
 * Admin has already refused anyone without a live `cape` grant, so reaching
 * here is admission; what Cape decides is which of its users the person is.
 * Matched by email (`findOrCreateSsoUser`): an existing account — the founder's
 * admin, an invited agent — is adopted untouched, and a granted person with no
 * account yet gets one as an agent (`member`, no team lead), the same rule as
 * Pampas. Promotion stays an admin's act in Cape → Settings → People, except with
 * `PEOPLE_MANAGED_BY=admin`, where the assertion's `app_role` is folded onto
 * the row (`lib/admin/people-from-admin.ts`).
 *
 * Before first boot it admits one person: `SEED_OWNER_EMAIL`, who comes out the
 * admin with the instance's tenant, as Fennec's owner does. Anybody else is
 * refused `setup_required` and nothing is made, so `/setup` stays open
 * (`@codefox/shared/auth/first-owner`).
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // The leg (state, redeem, replay, the link report, the feed fold) is the kit's; what is Cape's is which of its
  // users the claims become.
  return auth.codefoxCallback(request, async (claims) => {
    const user = await findOrCreateSsoUser(db, { email: claims.email, name: claims.name });
    // Before first boot, anybody but the owner: `setup_required`, and nobody is made.
    if ("refuse" in user) return user;
    // A deactivated account is refused: SSO must not be a way around the
    // switch (0014), the same rule the password form applies.
    if (user.deactivatedAt) return null;
    // While Codefox Admin manages people (PEOPLE_MANAGED_BY=admin), the role it granted becomes the row's, new or
    // not, through Settings → People' own service (last-admin rule, access log). Otherwise nothing changes.
    await foldCodefoxSignIn(user.id, claims.app_role);
    return user;
  });
}
