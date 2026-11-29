import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { requireStaff } from "@/lib/http/auth";
import { knowledgeListInputSchema, readKnowledgeUpload } from "@/lib/http/knowledge";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { searchParams } from "@/lib/http/schemas";
import { importKnowledge, listKnowledge } from "@/lib/knowledge/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    return dataResponse(await listKnowledge(db, actor, knowledgeListInputSchema.parse(searchParams(request))));
  });
}

export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    if (actor.role !== "admin") throw new AppError("forbidden", 403, "Only active managers can manage knowledge.");
    const input = await readKnowledgeUpload(request);
    return dataResponse(await importKnowledge(db, actor, input), { status: 201 });
  });
}
