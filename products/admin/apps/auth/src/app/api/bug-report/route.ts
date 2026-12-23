import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { bugReportDestination } from "@/config/env";
import { getCurrentAdmin } from "@/lib/session";

/**
 * The report is relayed from here because the intake is HMAC-signed and a secret shipped to a browser is no
 * secret. Any signed-in admin may file one: the only write here that is not `requireOwner`, because it changes
 * nobody's access.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const admin = await getCurrentAdmin();
  if (!admin) return Response.json({ error: "unauthorized" }, { status: 401 });

  return bugReportResponse(request, {
    destination: bugReportDestination(),
    // Stamped from the session, never read from the payload: identity is what a browser may not choose. The app id
    // stays `management`, the grant vocabulary's value.
    source: "management",
    orgId: admin.orgId,
    reporter: { email: admin.email, name: admin.name },
    notConfigured: "json",
  });
}
