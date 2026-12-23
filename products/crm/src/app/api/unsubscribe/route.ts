import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { unsubscribeContact, verifyUnsubscribeToken } from "@/modules/messaging/unsubscribe";

export const runtime = "nodejs";

/**
 * The `List-Unsubscribe` header's other half, public on purpose: mail providers fire the POST with no
 * session, and the token is the authorisation, for this one thing. GET unsubscribes too rather than asking
 * for a second click, as the bulk-sender rules want. Neither echoes the address back, so it cannot be used
 * to test whether a contact exists.
 */
async function handle(req: NextRequest): Promise<NextResponse> {
  const token = req.nextUrl.searchParams.get("t");
  const contactId = token ? verifyUnsubscribeToken(token) : null;
  if (!contactId) {
    return NextResponse.json({ error: "invalid or missing token" }, { status: 400 });
  }
  await unsubscribeContact(db, contactId);
  return NextResponse.json({ ok: true, unsubscribed: true });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  return handle(req);
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const res = await handle(req);
  if (res.status !== 200) return res;
  // A human followed the footer link: a page, not JSON.
  return new NextResponse(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>Unsubscribed</title>` +
      `<div style="font-family:system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;` +
      `max-width:32rem;margin:15vh auto;padding:0 1.5rem;line-height:1.6;color:#1c1917">` +
      `<h1 style="font-size:1.25rem;margin:0 0 .5rem">You've been unsubscribed</h1>` +
      `<p style="margin:0;color:#57534e">You won't receive any more emails from us. ` +
      `If this was a mistake, just reply to any earlier email and we'll put you back on.</p></div>`,
    { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}
