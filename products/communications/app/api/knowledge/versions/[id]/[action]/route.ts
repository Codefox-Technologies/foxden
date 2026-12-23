import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { knowledgeIdInputSchema, publishKnowledgeInputSchema, withdrawKnowledgeInputSchema } from "@/lib/http/knowledge";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { publishKnowledge, withdrawKnowledge } from "@/lib/knowledge/service";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string; action: string }> };

/** `POST /api/knowledge/versions/[id]/{publish,withdraw}`: whether replies may use this version. */
export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { action, ...path } = await context.params;
    if (action !== "publish" && action !== "withdraw") throw new AppError("resource_not_found", 404, "Not found.");
    const { id: versionId } = knowledgeIdInputSchema.parse(path);
    const body = await readJson(request);
    return dataResponse(action === "publish"
      ? await publishKnowledge(db, actor, { versionId, ...publishKnowledgeInputSchema.parse(body) })
      : await withdrawKnowledge(db, actor, { versionId, ...withdrawKnowledgeInputSchema.parse(body) }));
  });
}
