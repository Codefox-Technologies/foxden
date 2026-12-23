import { getSessionCtx } from "@/lib/auth";
import { accountFace } from "@/lib/people-profile";
import { grantedLinks, suiteLinks, suiteHome } from "@codefox/shared/apps/registry.ts";

export const dynamic = "force-dynamic";

/**
 * Admin is the Owner's console, so only an Owner is offered it. With no answer from Admin every other row
 * stays.
 */
export async function GET() {
  const ctx = await getSessionCtx().catch(() => null);
  const face = ctx ? await accountFace({ email: ctx.email }) : null;
  const owner = face?.owner === true;
  const all = suiteLinks("recall", process.env);
  const apps = face?.apps ?? all.map((link) => link.id);
  const links = grantedLinks(all, owner ? apps : apps.filter((app) => app !== "management"));
  return Response.json({ links, home: suiteHome(process.env) }, { headers: { "cache-control": "no-store" } });
}
