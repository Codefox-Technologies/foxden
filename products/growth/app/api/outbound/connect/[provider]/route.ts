import { isSameOrigin } from "@/lib/auth/request-guard";
import { requireApiUser } from "@/lib/auth/require";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { NONCE_COOKIE, saidCookie, startOutreachConnect, STATE_TTL_MS } from "@/lib/outbound/mail/oauth-connect";
import type { OutreachOAuthProvider } from "@/lib/outbound/mail/tokens";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PROVIDERS: readonly OutreachOAuthProvider[] = ["google", "microsoft"];
const BACK = "/settings/outreach";

/**
 * The state is signed for this person, its nonce in a cookie for the callback alone. Signed in, same origin,
 * never an agent (`startOutreachConnect` refuses one).
 */
export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { provider } = await params;
  if (!PROVIDERS.includes(provider as OutreachOAuthProvider)) return Response.redirect(`${env().BASE_URL}${BACK}`, 303);
  const form = await req.formData().catch(() => null);
  const started = await startOutreachConnect(getDb(), user, provider as OutreachOAuthProvider, { ownerId: form?.get("owner_id") ?? undefined });
  if ("error" in started) {
    return new Response(null, { status: 303, headers: { location: `${env().BASE_URL}${BACK}?result=failed`, "set-cookie": saidCookie(started.error), "cache-control": "no-store" } });
  }
  const secure = env().BASE_URL.startsWith("https:") ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: { location: started.url, "set-cookie": `${NONCE_COOKIE}=${started.cookie}; Path=${started.cookiePath}; Max-Age=${STATE_TTL_MS / 1000}; HttpOnly; SameSite=Lax${secure}`, "cache-control": "no-store" },
  });
}
