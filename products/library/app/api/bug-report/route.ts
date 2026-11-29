import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { routeUser } from "@/lib/auth/require";
import { bugReportDestination } from "@/lib/config/env";

/**
 * POST /api/bug-report: Library's half of the suite's bug-report button. The intake is HMAC-signed, so
 * the browser posts here, under Library's own session, and this route says who is reporting; the
 * unwired 503, the JSON parse, the relay and the status mapping are `bugReportResponse`'s.
 */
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
