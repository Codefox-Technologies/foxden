import { readCookie } from "@codefox/shared/http/cookies.ts";
import { requireApiUser } from "@/lib/auth/require";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import type { AdConnectionPlatform } from "@/lib/db/schema";
import { CALLBACK_PATH, finishConnect, GRANT_COOKIE, NONCE_COOKIE, saidCookie, STATE_TTL_MS } from "@/lib/paid/connect";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Where a start comes back: both come straight here from Growth's own start. */
const PLATFORMS: readonly AdConnectionPlatform[] = ["practice", "zernio"];

/**
 * `GET /api/ads/callback/<platform>`: where a start goes at once: the company linked its accounts at Zernio already,
 * and the practice platform asks nothing. The state is checked against the person
 * signed in and the cookie the start set, and consumed once; the sign-in's accounts go to the chooser (over Ads) in a sealed
 * cookie for ten minutes. The code and the state are never shown, and the nonce's cookie is cleared either way.
 */
export async function GET(req: Request, { params }: { params: Promise<{ platform: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { platform } = await params;
  const url = new URL(req.url);
  const go = (path: string, extra: string[] = []) => {
    const headers = new Headers({ location: `${env().BASE_URL}${path}`, "cache-control": "no-store", "referrer-policy": "no-referrer" });
    headers.append("set-cookie", `${NONCE_COOKIE}=; Path=${CALLBACK_PATH}; Max-Age=0; HttpOnly; SameSite=Lax`);
    for (const c of extra) headers.append("set-cookie", c);
    return new Response(null, { status: 303, headers });
  };
  if (!PLATFORMS.includes(platform as AdConnectionPlatform)) return go("/ads?result=unknown");
  if (url.searchParams.get("error")) return go("/ads?result=cancelled");
  const done = await finishConnect(getDb(), user, platform as AdConnectionPlatform, { state: url.searchParams.get("state"), code: url.searchParams.get("code"), cookie: readCookie(req, NONCE_COOKIE) });
  if ("error" in done) return go("/ads?result=failed", [saidCookie(done.error)]);
  const secure = env().BASE_URL.startsWith("https:") ? "; Secure" : "";
  return go("/ads?choose=1", [`${GRANT_COOKIE}=${encodeURIComponent(done.grant)}; Path=/ads; Max-Age=${STATE_TTL_MS / 1000}; HttpOnly; SameSite=Lax${secure}`]);
}
