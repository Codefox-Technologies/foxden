import { dismissAiRun, getAiRun } from "@/lib/ai/service";
import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { aiRunGetInputSchema } from "@/lib/http/assistance";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema, searchParams } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    const { id } = aiRunGetInputSchema.parse(await context.params);
    emptyInputSchema.parse(searchParams(request));
    return dataResponse(await getAiRun(db, actor, id));
  });
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = aiRunGetInputSchema.parse(await context.params);
    return dataResponse(await dismissAiRun(db, actor, id));
  });
}
