import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { orgIdForDomain } from "@codefox/shared/tenancy";
import { requireSameOrigin } from "@/lib/auth/request";
import { bugReportDestination, config } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";

/**
 * /api/bug-report — this instance's half of the suite bug-report button.
 *
 * The dialog cannot post to the work tracker directly: the intake is HMAC-signed and a
 * shared secret shipped to a browser is not a shared secret. So the report
 * lands here first, under Culpeo's own staff session, and this route's whole
 * job is to say who the reporter is. Everything else (the 503 when this
 * install is unwired, the JSON parse, the relay) is `bugReportResponse` in
 * `@codefox/shared/contracts/bug-report`.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Whether the rail should draw the button. The workspace is fetched in the
 * browser, so the shell asks rather than being handed a server-side flag.
 */
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    await requireStaff(request, getDatabase());
    return dataResponse({ configured: bugReportDestination() !== null });
  });
}

export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const user = await requireStaff(request, getDatabase());

    return bugReportResponse(request, {
      destination: bugReportDestination(),
      // Stamped here, never read from the payload: the body comes from a browser.
      source: "communications",
      // One tenant per instance, as every sibling relay does. Culpeo has no
      // sign-in domain policy, so it is the deployment's own host — never a
      // reporter's email domain, which varies by account.
      orgId: orgIdForDomain(new URL(config().BASE_URL).hostname),
      reporter: { email: user.email, name: user.name },
      notConfigured: "text",
    });
  });
}
