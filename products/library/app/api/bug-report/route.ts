import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { routeUser } from "@/lib/auth/require";
import { bugReportDestination } from "@/lib/config/env";

/** The intake is HMAC-signed, so the browser posts here and this route says who is reporting. */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const user = await routeUser();
  if (!user) return new Response("Unauthorized", { status: 401 });

  return bugReportResponse(request, {
    destination: bugReportDestination(),
    // Stamped here, never read from the payload: the body came from a browser.
    source: "library",
    orgId: user.organisationId,
    reporter: { email: user.email, name: user.name },
    notConfigured: "text",
  });
}
