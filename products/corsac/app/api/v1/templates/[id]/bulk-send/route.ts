import { apiActor, requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { withIdempotency } from "@/lib/api/idempotency";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { toApiBatch } from "@/lib/api/serialize";
import { BulkValidationError, createBulkBatch, getBatchProgress } from "@/lib/bulk/service";
import { db } from "@/lib/db/client";
import { bulkSendBodySchema } from "./schemas";

/**
 * POST /api/v1/templates/{id}/bulk-send: one separate document per row, each
 * created and sent by the worker through the same calls a single send uses.
 * Every row is checked first and nothing is queued unless all are clean; a bad
 * row is a 422 naming each row and its reasons. Answers 202 with the batch,
 * which GET /bulk-batches/{id} reports on. Idempotency-Key replays the 202.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const rawBody = Buffer.from(await req.arrayBuffer());
  return withIdempotency(req, rawBody, key.id, async () => {
    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return problem(422, "Validation failed", "The request body must be JSON");
    }
    const parsed = bulkSendBodySchema.safeParse(json);
    if (!parsed.success) return zodProblem(parsed.error);
    const doc = await requireKeyDocument(key, id, "template");
    if (doc instanceof Response) return doc;
    try {
      const batch = await createBulkBatch(db, {
        templateId: id,
        ownerId: key.createdBy,
        rows: parsed.data.rows,
        actor: apiActor(key),
      });
      const progress = (await getBatchProgress(db, batch.id))!;
      return Response.json(toApiBatch(progress), { status: 202 });
    } catch (e) {
      if (e instanceof BulkValidationError)
        return problem(422, "Validation failed", e.message, {}, { rows: e.rows });
      return apiError(e);
    }
  });
}
