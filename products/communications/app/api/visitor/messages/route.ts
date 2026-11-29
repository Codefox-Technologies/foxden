import { ATTACHMENT_MESSAGE_MAX_BYTES } from "@/lib/attachments/limits";
import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { sendVisitorMessage } from "@/lib/domain/visitor";
import { requireVisitor } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { consumeLimit } from "@/lib/http/limits";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { searchParams, visitorConversationInputSchema, visitorMessageInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const query = visitorConversationInputSchema.pick({ inbox: true }).parse(searchParams(request));
    const db = getDatabase();
    // Resolve and rate-limit the session BEFORE reading the body: the larger cap
    // is a multi-megabyte buffer, so only an authenticated, throttled visitor
    // (30/60s) may reach it — an unauthenticated POST is refused at 401 first.
    const session = await requireVisitor(request, query.inbox, db, true);
    await consumeLimit(db, `visitor-message:${session.digest}`, 30, 60);
    const input = visitorMessageInputSchema.parse(await readJson(request, ATTACHMENT_MESSAGE_MAX_BYTES));
    return dataResponse(await sendVisitorMessage(db, session.token, input), { status: 201 });
  });
}
