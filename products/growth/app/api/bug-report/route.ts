import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { domainOf, orgIdForDomain } from "@codefox/shared/tenancy/domains.ts";
import { currentUser } from "@/lib/auth/cookies";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { bugReportDestination } from "@/lib/config/env";

/**
 * The browser never talks to Pulse (its intake is signed). `source`, `orgId` and `reporter` are stamped from the
 * session, never read from the body.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  // A same-site page elsewhere must not file reports in a signed-in person's name.
  if (!isSameOrigin(request)) return new Response("Bad origin", { status: 403 });
  const user = await currentUser();
  if (!user) return new Response("Unauthorized", { status: 401 });
  return bugReportResponse(request, {
    destination: bugReportDestination(),
    source: "growth",
    // One company per install: the reporter's own domain names it, as Admin's organisation id does.
    orgId: orgIdForDomain(domainOf(user.email)),
    reporter: { email: user.email, name: user.name ?? null },
    notConfigured: "text",
  });
}
