import { clientIp } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { readPasswordForm, sameOrigin } from "@/lib/pages/link-password";
import { shareHeaderMap } from "@/lib/results-share/door";
import { checkSharePassword, openShare, shareCookieHeader } from "@/lib/results-share/public";

export const dynamic = "force-dynamic";
type Params = { params: Promise<{ token: string }> };

/**
 * The limits come before the password is read, and it is forgotten once checked. A right one sets the 12-hour
 * cookie.
 */
export async function POST(req: Request, { params }: Params): Promise<Response> {
  const { token } = await params;
  const db = getDb();
  // The address the person sees is the share's own, whatever the proxy handed on.
  const at = new URL(req.url);
  const page = new URL(`/share/${encodeURIComponent(token)}${at.search}`, at);
  // A route cannot hand off to a page with its status, so every answer is a 303 and the page reads `password=`.
  const back = (password: "wrong" | "closed" | "slow" | null, extra: Record<string, string> = {}) => {
    const to = new URL(page);
    if (password) to.searchParams.set("password", password);
    return new Response(null, { status: 303, headers: { ...shareHeaderMap(), Location: `${to.pathname}${to.search}`, ...extra } });
  };
  const opened = await openShare(db, token);
  if (opened.kind !== "live") return back(null);
  const share = opened.share;
  if (!share.passwordHash) return back(null);
  if (!sameOrigin(req)) return back(null);
  const body = await readPasswordForm(req);
  if (!body) return back(null);
  const checked = await checkSharePassword(db, share, body.get("password") ?? "", clientIp(req) ?? null);
  if (checked === "right") return back(null, { "Set-Cookie": shareCookieHeader(share) });
  if (checked === "too_many") return back("slow");
  if (checked === "closed") return back("closed");
  return back("wrong");
}
