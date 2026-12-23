import { after } from "next/server";
import { clientIp } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { answerShortLink, countClick, type LinkAnswer, type LinkVia } from "@/lib/pages/links";
import { checkLinkPassword, readPasswordForm, sameOrigin } from "@/lib/pages/link-password";
import { noticeResponse } from "@/lib/pages/serve";
import { countAfter } from "@/lib/pages/visits";
import { LINK_PASSWORD, SHORT_LINK_ENDED, SHORT_LINK_GONE, TOO_MANY } from "@/lib/pages/words";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * A click is counted after the answer has gone. A link that is not live is a 404 card, never a redirect. Every
 * answer is `no-store` and `noindex`, and no card carries a link card's tags, so a chat app's unfurl learns
 * nothing of where it goes.
 */
type Params = { params: Promise<{ code: string }> };
const QUIET = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } as const;
const redirect = (to: string, status: 302 | 303) => new Response(null, { status, headers: { location: to, ...QUIET } });
const card = { noCard: true } as const;

/** Carries the scan's flag on. */
const form = (code: string, via: LinkVia, extra: { error?: string; closed?: boolean } = {}) => ({
  ...card,
  form: { action: `/go/${encodeURIComponent(code)}`, label: LINK_PASSWORD.label, button: LINK_PASSWORD.button, qr: via === "qr", ...extra },
});

async function answered(req: Request, code: string, answer: LinkAnswer): Promise<{ res: Response; count?: { linkId: string; via: LinkVia } }> {
  if (answer.kind === "too_many") return { res: await noticeResponse(req, TOO_MANY, 429, card) };
  if (answer.kind === "gone") return { res: await noticeResponse(req, SHORT_LINK_GONE, 404, card) };
  if (answer.kind === "ended") return { res: answer.to ? redirect(answer.to, 302) : await noticeResponse(req, SHORT_LINK_ENDED, 410, card), count: { linkId: answer.linkId, via: answer.via } };
  if (answer.kind === "password") return { res: await noticeResponse(req, LINK_PASSWORD, 200, form(code, answer.via)) };
  return { res: redirect(answer.to, 302), count: { linkId: answer.linkId, via: answer.via } };
}

export async function GET(req: Request, { params }: Params): Promise<Response> {
  const { code } = await params;
  const db = getDb();
  const { res, count } = await answered(req, code, await answerShortLink(req, code, { db }));
  if (count) countAfter(() => countClick(db, { linkId: count.linkId, req, ip: clientIp(req) ?? null, via: count.via }), (task) => after(task));
  return res;
}

export async function HEAD(req: Request, { params }: Params): Promise<Response> {
  const { code } = await params;
  return (await answered(req, code, await answerShortLink(req, code))).res;
}

/** The limits come before the password is read, and it is forgotten once checked. A right one answers 303. */
export async function POST(req: Request, { params }: Params): Promise<Response> {
  const { code } = await params;
  const db = getDb();
  const answer = await answerShortLink(req, code, { db });
  if (answer.kind !== "password") return (await answered(new Request(req.url, { method: "GET", headers: req.headers }), code, answer)).res;
  // Another site's post is refused before its body is read.
  if (!sameOrigin(req)) return noticeResponse(req, LINK_PASSWORD, 200, form(code, answer.via));
  const body = await readPasswordForm(req);
  if (!body) return noticeResponse(req, LINK_PASSWORD, 200, form(code, answer.via));
  const via: LinkVia = body.get("qr") === "1" || answer.via === "qr" ? "qr" : "link";
  const checked = await checkLinkPassword(db, { linkId: answer.linkId, password: body.get("password") ?? "", req, ip: clientIp(req) ?? null });
  if (checked === "right") {
    // Counted as a person's GET of the link would be. The post's referrer is always the card itself, so "from" is
    // none.
    const headers = new Headers(req.headers);
    headers.delete("referer");
    const counted = new Request(req.url, { method: "GET", headers });
    countAfter(() => countClick(db, { linkId: answer.linkId, req: counted, ip: clientIp(req) ?? null, via }), (task) => after(task));
    return redirect(answer.to, 303);
  }
  if (checked === "too_many") return noticeResponse(req, TOO_MANY, 429, card);
  if (checked === "closed") return noticeResponse(req, LINK_PASSWORD, 200, form(code, via, { error: LINK_PASSWORD.closed, closed: true }));
  if (checked === "refused") return noticeResponse(req, LINK_PASSWORD, 200, form(code, via));
  return noticeResponse(req, LINK_PASSWORD, 200, form(code, via, { error: LINK_PASSWORD.wrong }));
}
