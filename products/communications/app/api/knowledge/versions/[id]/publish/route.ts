import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { knowledgeIdInputSchema, publishKnowledgeInputSchema } from "@/lib/http/knowledge";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { publishKnowledge } from "@/lib/knowledge/service";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = knowledgeIdInputSchema.parse(await context.params);
    const input = publishKnowledgeInputSchema.parse(await readJson(request));
    return dataResponse(await publishKnowledge(db, actor, { versionId: id, ...input }));
  });
}
