import { foldSignInRoleFromAdmin } from "@/lib/access/people-from-admin";
import { auth } from "@/lib/auth/kit";
import { findOrCreateSsoUser } from "@/lib/auth/sso";
import { db } from "@/lib/db/client";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // The leg (state, redeem, replay, the link report, the feed fold) is the kit's; what is Pampas' is
  // which of its users the claims become.
  return auth.codefoxCallback(request, async (claims) => {
    const user = await findOrCreateSsoUser(db, { email: claims.email, name: claims.name, admitted: true });
    if ("id" in user) await foldSignInRoleFromAdmin(user.id, claims.app_role);
    return user;
  });
}
