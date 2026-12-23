import { isSameOrigin } from "@/lib/auth/request-guard";
import { requireApiUser } from "@/lib/auth/require";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import type { AdConnectionPlatform } from "@/lib/db/schema";
import { CALLBACK_PATH, NONCE_COOKIE, saidCookie, startConnect, STATE_TTL_MS } from "@/lib/paid/connect";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PLATFORMS: readonly AdConnectionPlatform[] = ["google", "meta", "linkedin", "microsoft", "practice"];

/** A refusal goes back as a code in the address and its sentence in a cookie only this site sets. */
const failedWith = (sentence: string) => new Response(null, { status: 303, headers: { location: `${env().BASE_URL}/ads?result=failed`, "set-cookie": saidCookie(sentence), "cache-control": "no-store" } });

/**
 * `POST /api/ads/connect/<platform>`: the Connect dialog's Continue. The browser is sent to the platform's consent page
 * with a single-use state, and the nonce in a cookie for the callback alone. Signed in, same origin, a person who can
 * manage Growth only (`startConnect` refuses anyone else).
 */
export async function POST(req: Request, { params }: { params: Promise<{ platform: string }> }): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { platform } = await params;
  if (!PLATFORMS.includes(platform as AdConnectionPlatform)) return Response.redirect(`${env().BASE_URL}/ads?result=unknown`, 303);
  const started = await startConnect(getDb(), user, platform as AdConnectionPlatform);
  if ("error" in started) return failedWith(started.error);
  const secure = env().BASE_URL.startsWith("https:") ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: { location: started.url, "set-cookie": `${NONCE_COOKIE}=${started.cookie}; Path=${CALLBACK_PATH}; Max-Age=${STATE_TTL_MS / 1000}; HttpOnly; SameSite=Lax${secure}`, "cache-control": "no-store" },
  });
}
