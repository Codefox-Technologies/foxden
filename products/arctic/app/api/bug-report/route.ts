import { NextResponse } from "next/server";
import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { getSessionCtx } from "@/lib/auth";
import { bugReportDestination } from "@/lib/bug-report";

/**
 * POST /api/bug-report — this install's half of the suite bug-report button.
 *
 * The dialog cannot post to the work tracker directly: the intake is HMAC-signed and a
 * shared secret shipped to a browser is not a shared secret. So the report
 * lands here first, under Arctic's own session, and this route's whole job is
 * to say who the reporter is. Everything else (the 503 when this install is
 * unwired, the JSON parse, the relay) is `bugReportResponse` in
 * `@codefox/shared/contracts/bug-report`.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  return bugReportResponse(request, {
    destination: bugReportDestination(),
    // Stamped from the session, never read from the payload: the body comes
    // from a browser, and identity is exactly what a browser may not choose.
    source: "recall",
    orgId: ctx.orgId,
    reporter: { email: ctx.email, name: null },
    notConfigured: "json",
  });
}
