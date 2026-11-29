import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { knowledgeIdInputSchema, knowledgeSourceQueryInputSchema } from "@/lib/http/knowledge";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { searchParams } from "@/lib/http/schemas";
import { getKnowledgeSource } from "@/lib/knowledge/service";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    const { id } = knowledgeIdInputSchema.parse(await context.params);
    const { beforeVersion } = knowledgeSourceQueryInputSchema.parse(searchParams(request));
    return dataResponse(await getKnowledgeSource(db, actor, id, beforeVersion));
  });
}
