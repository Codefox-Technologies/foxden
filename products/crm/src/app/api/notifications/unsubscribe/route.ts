import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { verifyNoticeUnsubscribeToken } from "@/modules/notifications/email";
import { applyPreferences, topics } from "@/modules/notifications/preferences";

export const runtime = "nodejs";

/**
 * The way out of a notice email (`notifications/email.ts`): turns email off for the one topic the mail was
 * about, for the one person it went to, as Off under that topic in the bell's settings does. Public, like
 * `/api/unsubscribe`: a mail provider fires the one-click POST from its own servers with no session, and the
 * token is the authorisation. GET, the footer link, does the same and answers with a page. A bad token and a
 * topic this instance no longer has answer alike, and nothing about the person is echoed back.
 */
async function handle(req: NextRequest): Promise<string | null> {
  const token = req.nextUrl.searchParams.get("t");
  const claim = token ? verifyNoticeUnsubscribeToken(token) : null;
  const topic = claim ? topics().find((t) => t.id === claim.topic) : undefined;
  if (!claim || !topic) return null;
  await applyPreferences(db, claim.userId, { email: { [topic.id]: "off" }, inbox: {} });
  return topic.label;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  return (await handle(req)) === null
    ? NextResponse.json({ error: "invalid or missing token" }, { status: 400 })
    : NextResponse.json({ ok: true, unsubscribed: true });
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const label = await handle(req);
  const [title, line] =
    label === null
      ? ["This link does not work", "Change which emails you get from the bell in Fennec's sidebar, under Notification settings."]
      : ["Unsubscribed", `You will get no more ${label.toLowerCase()} emails. Turn them back on from the bell in Fennec's sidebar, under Notification settings.`];
  return new NextResponse(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>${title}</title>` +
      `<div style="font-family:system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;` +
      `max-width:32rem;margin:15vh auto;padding:0 1.5rem;line-height:1.6;color:#1c1917">` +
      `<h1 style="font-size:1.25rem;margin:0 0 .5rem">${title}</h1>` +
      `<p style="margin:0;color:#57534e">${line}</p></div>`,
    { status: label === null ? 400 : 200, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}
