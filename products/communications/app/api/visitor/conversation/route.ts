import { getDatabase } from "@/lib/db/client";
import { getVisitorConversation } from "@/lib/domain/visitor";
import { requireVisitor, visitorToken } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { searchParams, visitorConversationInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const input = visitorConversationInputSchema.parse(searchParams(request));
    // A browser carrying no credential at all has no conversation yet: `null`, not a failure, so the hosted page and
    // the widget open on the intro form without logging an error. A credential that no longer resolves still answers
    // 401 `visitor_session_required`, which is how the widget learns to drop a stale token.
    if (!visitorToken(request)) return dataResponse(null);
    const db = getDatabase();
    const session = await requireVisitor(request, input.inbox, db);
    return dataResponse(await getVisitorConversation(db, session.token, input.before));
  });
}
