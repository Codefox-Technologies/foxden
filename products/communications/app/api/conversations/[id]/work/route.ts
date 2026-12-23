import { WORK_DETAILS_MAX, WORK_TITLE_MAX } from "@codefox/shared/suite/work-messages.ts";
import { z } from "zod/v3";
import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { makeWorkFrom, workOf } from "@/lib/work/service";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const paramsSchema = z.object({ id: z.string().uuid() });
const makeSchema = z.object({
  /** Made by the dialog, so a second press makes no second item. */
  id: z.string().uuid(),
  boardId: z.string().min(1).max(120),
  title: z.string().trim().min(1).max(WORK_TITLE_MAX),
  details: z.string().trim().max(WORK_DETAILS_MAX),
}).strict();

/** What became of this conversation on the work boards. */
export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    return dataResponse(await workOf(db, actor, paramsSchema.parse(await context.params).id));
  });
}

/** Makes an item on a board from it, as the person pressing. */
export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = paramsSchema.parse(await context.params);
    return dataResponse(await makeWorkFrom(db, actor, id, makeSchema.parse(await readJson(request))));
  });
}
