import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { bugReportDestination } from "@/config/env";
import { getCurrentAdmin } from "@/lib/session";

/**
 * POST /api/bug-report — the console's half of the suite bug-report button.
 *
 * The dialog cannot post to the work tracker directly: the intake is HMAC-signed and a
 * shared secret shipped to a browser is not a shared secret. So the report
 * lands here first, under this console's own session cookie, and this route's
 * whole job is to say who the reporter is. Everything else (the 503 when this
 * install is unwired, the JSON parse, the relay) is `bugReportResponse` in
 * `@codefox/shared/contracts/bug-report`.
 *
 * Any signed-in admin may file one. This is the only write path in the console
 * that is not `requireOwner`, and deliberately so: a report is a description of
 * something being broken, not a change to anybody's access.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const admin = await getCurrentAdmin();
  if (!admin) return Response.json({ error: "unauthorized" }, { status: 401 });

  return bugReportResponse(request, {
    destination: bugReportDestination(),
    // Stamped from the session, never read from the payload: the body comes
    // from a browser, and identity is what a browser may not choose. The app id
    // stays `management` — that is the grant vocabulary and the enum value;
    // only the display face is "Admin" (registry.ts).
    source: "management",
    orgId: admin.orgId,
    reporter: { email: admin.email, name: admin.name },
    notConfigured: "json",
  });
}
