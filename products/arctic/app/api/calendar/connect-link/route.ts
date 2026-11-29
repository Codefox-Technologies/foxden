import { NextResponse } from "next/server";
import { isSameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { getSessionCtx } from "@/lib/auth";
import { fetchIcs, IcsFetchError, normalizeIcsUrl, occurrencesIn } from "@/lib/calendar-ics";
import { upsertCalendarConnection } from "@/lib/db";
import { appBaseOr } from "@/lib/deployment";

export const dynamic = "force-dynamic";

/**
 * Connect a calendar by its private iCal address (`lib/calendar-ics.ts`).
 *
 * Any signed-in person, for their own calendar, like the OAuth connect. The
 * link is test-read before it is stored, so a typo or a public (not private)
 * address is refused here rather than failing silently every minute. It is
 * stored encrypted where an OAuth refresh token goes and never sent back.
 *
 * A browser's Origin is checked against the address people reach Arctic at
 * (`appBaseOr`: `APP_URL`), not `req.url`: behind the box's proxy `req.url`
 * is the container's own address, so comparing with it refused every request.
 */
export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isSameOrigin({ origin: req.headers.get("origin") }, appBaseOr(req.url), "allow")) {
    return NextResponse.json({ error: "Reload the page and try again." }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as { url?: unknown };
  if (typeof body.url !== "string" || !body.url.trim()) {
    return NextResponse.json({ error: "Paste your calendar's private iCal address." }, { status: 400 });
  }
  let url: string;
  let upcoming = 0;
  let withLink = 0;
  try {
    url = normalizeIcsUrl(body.url);
    const now = Date.now();
    const week = occurrencesIn(await fetchIcs(url), now, now + 7 * 86_400_000);
    upcoming = week.length;
    // What the first sync will import: timed events carrying a meeting link.
    withLink = week.filter((o) => !o.isAllDay && o.meetingUrl).length;
  } catch (err) {
    const message = err instanceof IcsFetchError ? err.message : "That link could not be read as a calendar.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
  await upsertCalendarConnection({
    userId: ctx.userId,
    orgId: ctx.orgId,
    googleEmail: ctx.email,
    refreshToken: url,
    accessToken: null,
    tokenExpiry: null,
    autoJoin: false,
    autoJoinRule: "none",
    grantedScopes: [],
    provider: "ics",
  });
  return NextResponse.json({ ok: true, upcoming, withLink });
}
