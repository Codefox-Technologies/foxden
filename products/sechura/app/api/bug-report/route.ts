import { bugReportResponse } from "@codefox/shared/contracts/bug-report.ts";
import { domainOf, orgIdForDomain } from "@codefox/shared/tenancy/domains.ts";
import { currentActor, isSameOrigin } from "@/lib/auth/cookies";
import { bugReportDestination } from "@/lib/config/env";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return new Response(null, { status: 403 });
  const actor = await currentActor();
  if (!actor || actor.channel !== "ui") return new Response(null, { status: 401 });
  const { kind, email, name } = actor.principal;
  if (kind !== "member" || !email) return new Response(null, { status: 403 });

  return bugReportResponse(request, {
    destination: bugReportDestination(),
    source: "sechura",
    orgId: orgIdForDomain(domainOf(email)),
    reporter: { email, name },
    notConfigured: "text",
  });
}
