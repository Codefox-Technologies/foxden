import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { currentUser } from "@/lib/auth/cookies";
import { bugReportDestination, bugReportOrgId } from "@/lib/config/env";

/** The browser cannot post to the work tracker itself: the intake is signed with a secret it must not hold. */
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
