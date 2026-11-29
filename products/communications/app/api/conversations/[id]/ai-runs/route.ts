import { listAiRuns, requestAiRun } from "@/lib/ai/service";
import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { aiRunsListInputSchema, parseAiRunRequestInput } from "@/lib/http/assistance";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema, searchParams } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    const { id } = aiRunsListInputSchema.parse(await context.params);
    emptyInputSchema.parse(searchParams(request));
    return dataResponse(await listAiRuns(db, actor, id));
  });
}

export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = aiRunsListInputSchema.parse(await context.params);
    const input = parseAiRunRequestInput(await readJson(request));
    return dataResponse(await requestAiRun(db, actor, id, input), { status: 201 });
  });
}
