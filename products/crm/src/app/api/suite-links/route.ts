import { suiteLinksResponse } from "@codefox/shared/apps/links-route.ts";
import { getCurrentUser } from "@/lib/session";
import { accountFace } from "@/modules/access/workspace-profile";

export const dynamic = "force-dynamic";

/**
 * The rail's app switcher reads this (packages/brand/react/AppSwitcher.tsx): the apps Foxden Admin says the signed-in
 * person may open. With no answer (signed out, Admin not connected or not yet read) every row stays, as before.
 */
export async function GET() {
  const user = await getCurrentUser().catch(() => null);
  const face = user ? await accountFace({ email: user.email, name: user.name }).catch(() => null) : null;
  return suiteLinksResponse("fennec", process.env, face?.apps);
}
