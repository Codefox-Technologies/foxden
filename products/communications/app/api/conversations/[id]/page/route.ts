import { z } from "zod/v3";
import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { pageOf, writeUp } from "@/lib/knowledge/pages";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const paramsSchema = z.object({ id: z.string().uuid() });

/** Whether this conversation's answer is worth a page, or the page somebody began from it. */
export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    return dataResponse(await pageOf(db, actor, paramsSchema.parse(await context.params).id));
  });
}

/** Begins the page, as the person pressing. */
export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    return dataResponse(await writeUp(db, actor, paramsSchema.parse(await context.params).id));
  });
}
