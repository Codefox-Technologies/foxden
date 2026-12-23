import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { bugReportDestination } from "@/lib/config/env";
import { instanceOrgId } from "@/lib/suite/notify";

/**
 * The browser cannot post to the tracker: its intake is HMAC-signed and the secret must not reach a browser.
 * This route says who the reporter is, from the session.
 */
export async function POST(request: Request): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;

  return bugReportResponse(request, {
    destination: bugReportDestination(),
    // Stamped here, never read from the payload: the body comes from a browser.
    source: "corsac",
    orgId: instanceOrgId(),
    reporter: { email: user.email, name: user.name ?? null },
    notConfigured: "text",
  });
}
