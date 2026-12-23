import { z } from "zod/v3";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { placesForWork } from "@/lib/work/service";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

/** The boards this person may put this conversation's ask on. */
export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    const { id } = z.object({ id: z.string().uuid() }).parse(await context.params);
    return dataResponse(await placesForWork(db, actor, id));
  });
}
