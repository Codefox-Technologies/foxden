import { NextResponse } from "next/server";
import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { getSessionCtx } from "@/lib/auth";
import { bugReportDestination, withoutMeetingTitles } from "@/lib/bug-report";

/**
 * The report comes here first because the intake is HMAC-signed, and a secret shipped to a browser is not a
 * secret.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  // A meeting page's address carries its title, which never leaves for the tracker.
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const cleaned = new Request(request.url, {
    method: "POST",
    headers: request.headers,
    body: JSON.stringify(withoutMeetingTitles(body)),
  });

  return bugReportResponse(cleaned, {
    destination: bugReportDestination(),
    // Stamped from the session, never read from the payload.
    source: "recall",
    orgId: ctx.orgId,
    reporter: { email: ctx.email, name: null },
    notConfigured: "json",
  });
}
