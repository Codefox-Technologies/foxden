import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { restartVisitorSession } from "@/lib/domain/visitor";
import { visitorSessionsPer5Minutes } from "@/lib/embed/config";
import { embeddedRequest, requireVisitor, visitorCarrier, visitorCookies } from "@/lib/http/auth";
import { consumeLimit } from "@/lib/http/limits";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { searchParams, visitorConversationInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

// The widget's "new conversation" button: same guards and cookie handling as the session route, but for a visitor
// who already holds a session. A restart mints a new session and counts against the same global new-session limit.
export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const query = visitorConversationInputSchema.pick({ inbox: true }).parse(searchParams(request));
    const db = getDatabase();
    const session = await requireVisitor(request, query.inbox, db, true);
    await consumeLimit(db, "visitor-session:global", visitorSessionsPer5Minutes(), 5 * 60);
    const restarted = await restartVisitorSession(db, session.token);
    return dataResponse(
      { sessionId: restarted.sessionId, expiresAt: restarted.expiresAt.toISOString(), ...(visitorCarrier(request) === "bearer" ? { token: restarted.token } : {}) },
      {
        status: 201,
        headers: visitorCookies(restarted.token, restarted.expiresAt, embeddedRequest(request)),
      },
    );
  });
}
