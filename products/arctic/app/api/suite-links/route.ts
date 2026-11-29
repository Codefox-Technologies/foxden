import { getSessionCtx } from "@/lib/auth";
import { accountFace } from "@/lib/people-profile";
import { grantedLinks, suiteLinks, suiteHome } from "@codefox/shared/apps/registry.ts";

export const dynamic = "force-dynamic";

/**
 * The rail's app switcher reads this (packages/brand/react/AppSwitcher.tsx).
 *
 * It lists the apps Admin says the person may open (`face.apps`). Admin is the Owner's console: a row that leads a
 * meeting-only person to a page they cannot open reads as broken, so only an Owner is offered it. With no answer
 * from Admin every other row stays, as before.
 */
export async function GET() {
  const ctx = await getSessionCtx().catch(() => null);
  const face = ctx ? await accountFace({ email: ctx.email }) : null;
  const owner = face?.owner === true;
  const links = grantedLinks(suiteLinks("recall", process.env), face?.apps).filter((link) => owner || link.id !== "management");
  return Response.json({ links, home: suiteHome(process.env) }, { headers: { "cache-control": "no-store" } });
}
