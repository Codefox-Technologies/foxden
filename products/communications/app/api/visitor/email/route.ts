import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { setVisitorEmail } from "@/lib/domain/visitor";
import { requireVisitor } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { searchParams, visitorConversationInputSchema, visitorEmailInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

export async function PUT(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const { inbox } = visitorConversationInputSchema.pick({ inbox: true }).parse(searchParams(request));
    const input = visitorEmailInputSchema.parse(await readJson(request));
    const db = getDatabase();
    const session = await requireVisitor(request, inbox, db, true);
    return dataResponse(await setVisitorEmail(db, session.token, input));
  });
}
