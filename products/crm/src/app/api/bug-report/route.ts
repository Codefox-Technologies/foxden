import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { domainOf, orgIdForDomain } from "@codefox/shared/tenancy";
import { allowedEmailDomains, bugReportDestination } from "@/config/env";
import { getCurrentUser } from "@/lib/session";

/**
 * POST /api/bug-report — Fennec's half of the suite bug-report button.
 *
 * The dialog cannot post to the work tracker directly: the intake is HMAC-signed and a
 * shared secret shipped to a browser is not a shared secret. So the report
 * lands here first, under Fennec's own session cookie, and this route's whole
 * job is to say who the reporter is. Everything else (the 503 when this
 * install is unwired, the JSON parse, the relay) is `bugReportResponse` in
 * `@codefox/shared/contracts/bug-report`.
 *
 * **Not the Pulse handoff.** That bridge (`modules/pulse/handoff.ts`) carries
 * customer pipeline into Discovery on its own envelope, its own secret and its
 * own durable outbox. This is an engineer's screenshot going to triage. They
 * share a destination host and nothing else.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });

  return bugReportResponse(request, {
    destination: bugReportDestination(),
    // Stamped here, never read from the payload: the body comes from a browser,
    // and identity is exactly what a browser may not choose for itself.
    source: "fennec",
    // Fennec is single-tenant per deployment, so the instance's own org is the
    // honest answer — derived from its sign-in policy rather than hard-coded a
    // second time, the same way Corsac's `instanceOrgId` does it. An instance
    // that names no domain falls back on the reporter's own domain, never on
    // codefox.ai: that fallback filed every such client's report as Codefox's.
    orgId: orgIdForDomain(allowedEmailDomains()[0] ?? domainOf(user.email)),
    reporter: { email: user.email, name: user.name },
    notConfigured: "json",
  });
}
