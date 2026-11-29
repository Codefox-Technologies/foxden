import { suiteLinksResponse } from "@codefox/shared/apps/links-route.ts";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { accountFace } from "@/lib/org";

export const dynamic = "force-dynamic";

/**
 * The rail's app switcher reads this (packages/brand/react/AppSwitcher.tsx): the apps Foxden Admin says the signed-in
 * operator may open. With no answer (signed out, Admin not connected or not yet read) every row stays, as before.
 */
export async function GET(request: Request) {
  const user = await requireStaff(request, getDatabase()).catch(() => null);
  const face = user ? await accountFace({ email: user.email, name: user.name }).catch(() => null) : null;
  return suiteLinksResponse("communications", process.env, face?.apps);
}
