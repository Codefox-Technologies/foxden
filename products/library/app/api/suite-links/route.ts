import { suiteLinksResponse } from "@codefox/shared/apps/links-route.ts";
import { currentUser } from "@/lib/auth/cookies";
import { accountFace } from "@/lib/settings/workspace";

export const dynamic = "force-dynamic";

/**
 * The rail's app switcher reads this (packages/brand/react/AppSwitcher.tsx): the apps Foxden Admin says the signed-in
 * person may open. With no answer (signed out, Admin not connected or not yet read) every row stays, as before.
 */
export async function GET() {
  const user = await currentUser().catch(() => null);
  const face = user ? await accountFace({ email: user.email, name: user.name }).catch(() => null) : null;
  return suiteLinksResponse("library", process.env, face?.apps);
}
