import { bugReportResponse } from "@codefox/shared/contracts/bug-report";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { bugReportDestination } from "@/lib/config/env";
import { instanceOrgId } from "@/lib/suite/notify";

/**
 * POST /api/bug-report — this instance's half of the suite bug-report button.
 *
 * The dialog cannot post to the work tracker directly: the intake is HMAC-signed and a
 * shared secret shipped to a browser is not a shared secret. So the report
 * lands here first, under Corsac's own session cookie, and this route is what
 * says who the reporter is. Everything else (the 503 when this install is
 * unwired, the JSON parse, the relay) is `bugReportResponse` in
 * `@codefox/shared/contracts/bug-report`.
 *
 * Dashboard chrome, not part of the public /api/v1 surface.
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
