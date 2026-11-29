import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { currentUser } from "@/lib/auth/cookies";
import { bugReportDestination, bugReportOrgId } from "@/lib/config/env";

/**
 * POST /api/bug-report — this instance's half of the suite bug-report button.
 *
 * The dialog cannot post to the work tracker directly: the intake is HMAC-signed and a
 * shared secret shipped to a browser is not a shared secret. So the report
 * lands here first, under Pampas' own session cookie, and this route's whole
 * job is to say who the reporter is. Everything else (the 503 when this
 * install is unwired, the JSON parse, the relay) is `bugReportResponse` in
 * `@codefox/shared/contracts/bug-report`.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const user = await currentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });

  return bugReportResponse(request, {
    destination: bugReportDestination(),
    // Stamped here, never read from the payload: the body comes from a browser.
    source: "pampas",
    // The instance's own org (`bugReportOrgId`), as MCP's report_bug stamps it.
    orgId: bugReportOrgId(),
    reporter: { email: user.email, name: user.name ?? null },
    notConfigured: "text",
  });
}
