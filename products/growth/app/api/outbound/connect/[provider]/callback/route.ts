import { readCookie } from "@codefox/shared/http/cookies.ts";
import { requireApiUser } from "@/lib/auth/require";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { finishOutreachConnect, NONCE_COOKIE, saidCookie } from "@/lib/outbound/mail/oauth-connect";
import { callbackPath, type OutreachOAuthProvider } from "@/lib/outbound/mail/tokens";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PROVIDERS: readonly OutreachOAuthProvider[] = ["google", "microsoft"];

/**
 * The state is checked against the person signed in and the cookie the start set; the mailbox is kept only once
 * it is proved. The code and the state are never shown, and the nonce's cookie is cleared either way.
 */
export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { provider } = await params;
  if (!PROVIDERS.includes(provider as OutreachOAuthProvider)) return new Response("Not found", { status: 404 });
  const p = provider as OutreachOAuthProvider;
  const url = new URL(req.url);
  const go = (path: string, extra: string[] = []) => {
    const headers = new Headers({ location: `${env().BASE_URL}${path}`, "cache-control": "no-store", "referrer-policy": "no-referrer" });
    headers.append("set-cookie", `${NONCE_COOKIE}=; Path=${callbackPath(p)}; Max-Age=0; HttpOnly; SameSite=Lax`);
    for (const c of extra) headers.append("set-cookie", c);
    return new Response(null, { status: 303, headers });
  };
  const done = await finishOutreachConnect(getDb(), user, p, {
    state: url.searchParams.get("state"),
    code: url.searchParams.get("code"),
    error: url.searchParams.get("error"),
    cookie: readCookie(req, NONCE_COOKIE),
  });
  if ("error" in done) return go("/settings/outreach?result=failed", [saidCookie(done.error)]);
  return go(`/settings/outreach/mailboxes/${done.id}`);
}
