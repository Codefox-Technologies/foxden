import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { addLeadInFennec, fennecViewFor } from "@/lib/fennec";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { conversationGetInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

/** Who the visitor is in Fennec (FNC-550): asked by this server, never the browser. */
export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    const { id } = conversationGetInputSchema.pick({ id: true }).parse(await context.params);
    return dataResponse(await fennecViewFor(db, actor, id));
  });
}

/** "Add as a lead": Fennec opens an inbound lead from the conversation; a second press answers the same lead. */
export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = conversationGetInputSchema.pick({ id: true }).parse(await context.params);
    return dataResponse(await addLeadInFennec(db, actor, id));
  });
}
