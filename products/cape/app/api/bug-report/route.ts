import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { orgIdForDomain } from "@codefox/shared/tenancy";
import { consoleUser } from "@/lib/agent/api";
import { allowedEmailDomains, bugReportDestination } from "@/lib/config/env";

/**
 * POST /api/bug-report — this instance's half of the suite bug-report button.
 *
 * The dialog cannot post to the work tracker directly: the intake is HMAC-signed and a
 * shared secret shipped to a browser is not a shared secret. So the report
 * lands here first, under Cape's own session cookie, and this route's whole
 * job is to say who the reporter is. Everything else (the 503 when this
 * install is unwired, the JSON parse, the relay) is `bugReportResponse` in
 * `@codefox/shared/contracts/bug-report`.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  // The console's own write guard: same origin, signed in, and the access decision — a user Codefox has revoked
  // could otherwise still post reports here, though every other route refuses her.
  const user = await consoleUser(request, true);
  if (user instanceof Response) return user;

  return bugReportResponse(request, {
    destination: bugReportDestination(),
    // Stamped here, never read from the payload: the body comes from a browser.
    source: "cape",
    // Cape has no per-row tenancy column, so the instance's own org is the
    // honest answer — derived from its sign-in policy, as Pampas does and as
    // Cape's Fennec link already does (`lib/fennec/settings.ts`).
    orgId: orgIdForDomain(allowedEmailDomains()[0] ?? "codefox.ai"),
    reporter: { email: user.email, name: user.name ?? null },
    notConfigured: "text",
  });
}
