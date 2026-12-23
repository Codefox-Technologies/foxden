import { signInDoors } from "@/lib/auth/codefox";
import { isSameOrigin, requestMeta, setSessionCookie } from "@/lib/auth/cookies";
import { consumeMagicLink } from "@/lib/auth/magic-link";
import { createSession } from "@/lib/auth/session";
import { allowedEmailDomains, env } from "@/lib/config/env";
import { withCommandTx } from "@/lib/db/tx";

export const dynamic = "force-dynamic";

/**
 * A POST from the confirm page, never the emailed GET: link scanners open
 * links, and a GET that consumed the token would burn it before the person did.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  // A link mailed before Codefox was switched on is not spent: the door is dark.
  if (!signInDoors().magicLink) return Response.redirect(new URL("/login?error=not_configured", env().BASE_URL), 303);
  const form = await req.formData().catch(() => null);
  if (!form) return new Response("Invalid form", { status: 400 });
  const token = String(form.get("token") ?? "");
  const principalId = await consumeMagicLink(token, allowedEmailDomains());
  if (!principalId) return Response.redirect(new URL("/login?error=expired", env().BASE_URL), 303);
  const { token: session } = await withCommandTx((tx) => createSession(tx, principalId, "magic_link", requestMeta(req)));
  await setSessionCookie(session);
  return Response.redirect(new URL("/", env().BASE_URL), 303);
}
