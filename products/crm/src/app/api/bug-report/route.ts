import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { domainOf, orgIdForDomain } from "@codefox/shared/tenancy";
import { allowedEmailDomains, bugReportDestination } from "@/config/env";
import { getCurrentUser } from "@/lib/session";

/**
 * The dialog cannot post to the work tracker itself: the intake is HMAC-signed, and a secret shipped to a
 * browser is not a secret. This route's job is to say who the reporter is; the rest is
 * `bugReportResponse`. Not the Pulse handoff (`modules/pulse/handoff.ts`), which has its own envelope,
 * secret and outbox.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  return bugReportResponse(request, {
    destination: bugReportDestination(),
    // Stamped here, never read from the payload: a browser may not choose its own identity.
    source: "fennec",
    // From this instance's sign-in policy. An instance that names no domain falls back on the reporter's own,
    // never on codefox.ai.
    orgId: orgIdForDomain(allowedEmailDomains()[0] ?? domainOf(user.email)),
    reporter: { email: user.email, name: user.name },
    notConfigured: "json",
  });
}
