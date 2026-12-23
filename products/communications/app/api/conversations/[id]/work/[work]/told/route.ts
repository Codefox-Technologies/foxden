import { z } from "zod/v3";
import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { markTold } from "@/lib/work/service";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string; work: string }> };

/** The customer knows already: finished work stops asking for a reply. */
export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id, work } = z.object({ id: z.string().uuid(), work: z.string().uuid() }).parse(await context.params);
    await markTold(db, actor, id, work);
    return dataResponse({ ok: true });
  });
}
