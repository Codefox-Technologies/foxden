import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { orgIdForDomain } from "@codefox/shared/tenancy";
import { consoleUser } from "@/lib/agent/api";
import { allowedEmailDomains, bugReportDestination } from "@/lib/config/env";

/**
 * The browser cannot post to the work tracker: the intake is HMAC-signed, and a secret shipped to a browser is not a
 * secret.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  // The access decision too: a user Codefox has revoked could otherwise still post reports here.
  const user = await consoleUser(request, true);
  if (user instanceof Response) return user;

  return bugReportResponse(request, {
    destination: bugReportDestination(),
    // Stamped here, never read from the payload: the body comes from a browser.
    source: "cape",
    // Cape has no per-row tenancy column, so the instance's own org is the honest answer.
    orgId: orgIdForDomain(allowedEmailDomains()[0] ?? "codefox.ai"),
    reporter: { email: user.email, name: user.name ?? null },
    notConfigured: "text",
  });
}
