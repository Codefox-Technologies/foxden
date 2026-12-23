import { isSameOrigin } from "@/lib/auth/request-guard";
import { requireApiUser } from "@/lib/auth/require";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { CALLBACK_PATH, PKCE_COOKIE, saidCookie, startLinkedIn, startMastodon, startMeta, STATE_TTL_MS } from "@/lib/social/connect";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The reason is a code the page words, never free text. */
const back = (result: string) => Response.redirect(`${env().BASE_URL}/social/accounts?result=${encodeURIComponent(result)}`, 303);
/**
 * A code in the address and the sentence in a cookie only this site sets, so no link can put words on the
 * page.
 */
const failedWith = (sentence: string, network: string) =>
  new Response(null, { status: 303, headers: { location: `${env().BASE_URL}/social/accounts?result=failed&network=${network}`, "set-cookie": saidCookie(sentence), "cache-control": "no-store" } });

/**
 * The state and the PKCE verifier are in a cookie for the callback alone. Signed in, same origin, a person
 * only.
 */
export async function POST(req: Request, { params }: { params: Promise<{ network: string }> }): Promise<Response> {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { network } = await params;
  const form = await req.formData().catch(() => null);
  if (!form || (network !== "mastodon" && network !== "linkedin" && network !== "meta")) return back("unknown");
  const whose = form.get("whose") === "company" ? "company" : "own";
  const accountId = typeof form.get("account") === "string" && form.get("account") ? String(form.get("account")) : null;
  const started =
    network === "linkedin"
      ? await startLinkedIn(getDb(), user, { whose, scope: form.get("scope") === "pages" ? "pages" : "profiles", accountId })
      : network === "meta"
        ? await startMeta(getDb(), user)
        : await startMastodon(getDb(), user, { whose, server: form.get("server"), accountId });
  if ("error" in started) return failedWith(started.error, network);
  const secure = env().BASE_URL.startsWith("https:") ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: {
      location: started.url,
      "set-cookie": `${PKCE_COOKIE}=${started.cookie}; Path=${CALLBACK_PATH}; Max-Age=${STATE_TTL_MS / 1000}; HttpOnly; SameSite=Lax${secure}`,
      "cache-control": "no-store",
    },
  });
}
