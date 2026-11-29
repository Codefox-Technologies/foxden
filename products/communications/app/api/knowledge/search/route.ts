import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { knowledgeSearchInputSchema } from "@/lib/http/knowledge";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { searchParams } from "@/lib/http/schemas";
import { retrieveKnowledge } from "@/lib/knowledge/retrieval";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    return dataResponse(await retrieveKnowledge(db, actor, knowledgeSearchInputSchema.parse(searchParams(request))));
  });
}
