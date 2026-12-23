import { readCookie } from "@codefox/shared/http/cookies.ts";
import { requireApiUser } from "@/lib/auth/require";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { CALLBACK_PATH, finishLinkedIn, finishMastodon, finishMeta, GRANT_COOKIE, PKCE_COOKIE, saidCookie, STATE_TTL_MS } from "@/lib/social/connect";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The state is checked against the person signed in and the cookie the start set. The code and the state are
 * never shown, and the cookie is cleared either way.
 */
export async function GET(req: Request, { params }: { params: Promise<{ network: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { network } = await params;
  const url = new URL(req.url);
  const go = (query: string, said?: string) => {
    const headers = new Headers({ location: `${env().BASE_URL}/social/accounts?${query}`, "cache-control": "no-store", "referrer-policy": "no-referrer" });
    headers.append("set-cookie", `${PKCE_COOKIE}=; Path=${CALLBACK_PATH}; Max-Age=0; HttpOnly; SameSite=Lax`);
    if (said) headers.append("set-cookie", saidCookie(said));
    return new Response(null, { status: 303, headers });
  };
  if (network !== "mastodon" && network !== "linkedin" && network !== "meta") return go("result=unknown");
  if (url.searchParams.get("error")) return go(`result=cancelled&network=${network}`);
  const input = { state: url.searchParams.get("state"), code: url.searchParams.get("code"), cookie: readCookie(req, PKCE_COOKIE) };
  const done = network === "linkedin" ? await finishLinkedIn(getDb(), user, input) : network === "meta" ? await finishMeta(getDb(), user, input) : await finishMastodon(getDb(), user, input);
  if ("error" in done) return go(`result=failed&network=${network}`, done.error);
  if ("grant" in done) {
    // The grant rides sealed in a cookie for the chooser alone, ten minutes.
    const headers = new Headers({ location: `${env().BASE_URL}/social/accounts?choose=pages`, "cache-control": "no-store", "referrer-policy": "no-referrer" });
    headers.append("set-cookie", `${PKCE_COOKIE}=; Path=${CALLBACK_PATH}; Max-Age=0; HttpOnly; SameSite=Lax`);
    headers.append("set-cookie", `${GRANT_COOKIE}=${encodeURIComponent(done.grant)}; Path=/social; Max-Age=${STATE_TTL_MS / 1000}; HttpOnly; SameSite=Lax${env().BASE_URL.startsWith("https:") ? "; Secure" : ""}`);
    return new Response(null, { status: 303, headers });
  }
  return go(`result=${done.reconnected ? "reconnected" : "connected"}&network=${network}`);
}
