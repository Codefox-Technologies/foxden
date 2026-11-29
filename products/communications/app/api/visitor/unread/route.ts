import { getDatabase } from "@/lib/db/client";
import { unreadCount } from "@/lib/domain/visitor";
import { requireVisitor, visitorToken } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { searchParams, visitorConversationInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const { inbox } = visitorConversationInputSchema.pick({ inbox: true }).parse(searchParams(request));
    // The status frame asks on every page load, before most visitors ever start a chat. A request carrying no
    // credential at all is "no session yet", not a failure: 204 with nothing in it, so a fresh page logs no error.
    // A credential that no longer resolves still answers 401, which is how the frame learns to drop a stale token.
    if (!visitorToken(request)) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    const db = getDatabase();
    const session = await requireVisitor(request, inbox, db);
    return dataResponse(await unreadCount(db, session.token));
  });
}
