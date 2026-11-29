import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { unsubscribeContact, verifyUnsubscribeToken } from "@/modules/messaging/unsubscribe";

export const runtime = "nodejs";

/**
 * The other half of the `List-Unsubscribe` header — deliberately public.
 *
 * POST is the one-click path: mail providers fire it from their own
 * infrastructure with no cookies, no session and no browser, so requiring
 * auth here would make the header a lie. The token is the authorisation, and
 * it grants exactly one capability.
 *
 * GET is the footer-link path a human clicks. It performs the unsubscribe too
 * rather than showing a confirm button: an unsubscribe link that needs a
 * second click is the pattern the bulk-sender rules exist to stamp out, and
 * there is no destructive outcome to guard against — the contact stays in the
 * CRM, only the mail stops.
 *
 * Both paths answer identically for a good and a bad token beyond the status
 * code, and neither echoes the address back, so the endpoint cannot be used
 * to test whether a given contact id exists.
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
  // A human followed the footer link — give them a page, not JSON.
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
