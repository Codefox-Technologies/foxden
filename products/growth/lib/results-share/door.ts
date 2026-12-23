import type { NextRequest, NextResponse } from "next/server";
import { securityHeaderMap } from "@codefox/shared/http/security-headers.mjs";
import { and, eq, isNull } from "drizzle-orm";
import { clientIp } from "@/lib/auth/request-guard";
import { getDb, type Db } from "@/lib/db/client";
import { trackedSites } from "@/lib/db/schema";
import { noticeResponse } from "@/lib/pages/serve";
import type { NoticeForm } from "@/lib/pages/render";
import { countShareView, openShare, shareCookieName, shareCookieOpens, shareMayView } from "./public";
import { shareByToken, type ShareRow } from "./shares";
import { SHARE_WORDS } from "./words";

/**
 * The door of `/share/<token>`, run by the proxy before the page: the address's limit, what the token opens, the
 * password, and the day's count of views. Only a live share the viewer may see goes on to the page; everything else
 * is answered here with its own status.
 */

type Next = typeof NextResponse;

/** Every header a share's address wears: the reader's (no referrer, never indexed, never kept by a cache) and its framing. */
export function shareHeaderMap(frameFrom: readonly string[] = []): Record<string, string> {
  return {
    ...securityHeaderMap({ referrer: "no-referrer", framing: frameFrom.length ? { allow: [...frameFrom] } : "deny" }),
    "X-Robots-Tag": "noindex, nofollow",
    "Cache-Control": "private, no-store",
  };
}

/** The `https` origins a share with embed on may sit inside: its site's own hosts, or every live tracked site's for a share of all. */
export async function frameOrigins(db: Db, share: Pick<ShareRow, "embed" | "siteId">): Promise<string[]> {
  if (!share.embed) return [];
  const rows = await db.select({ hosts: trackedSites.hosts }).from(trackedSites).where(and(isNull(trackedSites.archivedAt), share.siteId ? eq(trackedSites.id, share.siteId) : undefined));
  return [...new Set(rows.flatMap((r) => r.hosts).map((h) => `https://${h.toLowerCase()}`))];
}

/** The headers of the page: framing is opened only for `embed=1` on a share that allows it. */
export async function shareHeaders(token: string, req: NextRequest): Promise<Record<string, string>> {
  if (req.nextUrl.searchParams.get("embed") !== "1") return shareHeaderMap();
  const share = await shareByToken(getDb(), token);
  return shareHeaderMap(share && share.state === "live" ? await frameOrigins(getDb(), share) : []);
}

export async function shareCard(req: Request, words: { title: string; body: string }, status: number, opts: { form?: NoticeForm; noCard?: boolean } = { noCard: true }): Promise<Response> {
  const res = await noticeResponse(req, words, status, opts);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(shareHeaderMap())) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

/** The framework's own fetches of it are not a view. */
const opening = (req: NextRequest) => req.method === "GET" && !req.headers.get("rsc") && !req.headers.get("next-router-prefetch") && req.headers.get("purpose") !== "prefetch";

export async function shareDoor(token: string, req: NextRequest, next: Next): Promise<NextResponse | null> {
  const answer = async (res: Response) => new next(res.body, { status: res.status, headers: res.headers });
  if (!shareMayView(clientIp(req) ?? null)) return answer(await shareCard(req, SHARE_WORDS.slow, 429));
  if (req.method === "POST") {
    const to = next.rewrite(new URL(`/share/${encodeURIComponent(token)}/password${req.nextUrl.search}`, req.nextUrl));
    for (const [k, v] of Object.entries(shareHeaderMap())) to.headers.set(k, v);
    return to;
  }
  const db = getDb();
  const opened = await openShare(db, token);
  if (opened.kind === "unknown" || opened.kind === "ended") {
    const to = next.rewrite(new URL(`/share/${encodeURIComponent(token)}/gone?why=${opened.kind}`, req.nextUrl), { status: opened.kind === "unknown" ? 404 : 410 });
    for (const [k, v] of Object.entries(shareHeaderMap())) to.headers.set(k, v);
    return to;
  }
  const share = opened.share;
  if (share.passwordHash && !shareCookieOpens(share, req.cookies.get(shareCookieName(share))?.value)) return null;
  if (opening(req) && !(await countShareView(db, share))) return answer(await shareCard(req, SHARE_WORDS.busy, 429));
  return null;
}
