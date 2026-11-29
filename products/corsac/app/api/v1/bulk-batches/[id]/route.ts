import { requireApiKey } from "@/lib/api/auth";
import { problem } from "@codefox/shared/http/problems";
import { toApiBatch } from "@/lib/api/serialize";
import { getBatchProgress } from "@/lib/bulk/service";
import { db } from "@/lib/db/client";

/**
 * GET /api/v1/bulk-batches/{id}: how a bulk send is going. A key reaches the
 * batches its creator started, the rule every other v1 resource applies; any
 * other id is a 404.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const progress = await getBatchProgress(db, id);
  if (!progress || progress.createdBy !== key.createdBy)
    return problem(404, "Not found", `bulk batch not found: ${id}`);
  return Response.json(toApiBatch(progress));
}
