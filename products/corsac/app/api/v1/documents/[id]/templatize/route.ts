import type { z } from "zod/v3";
import { apiActor, requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { withIdempotency } from "@/lib/api/idempotency";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { toApiDocument } from "@/lib/api/serialize";
import { db } from "@/lib/db/client";
import { getDocumentDetail } from "@/lib/documents/queries";
import { templatize } from "@/lib/documents/templates";
import { templatizeBodySchema } from "./schemas";

/**
 * POST /api/v1/documents/{id}/templatize — "save as template" (spec §4):
 * deep-copies the document (any status) into a fresh template whose
 * recipients become role-labeled placeholders with no credentials.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const rawBody = Buffer.from(await req.arrayBuffer());
  return withIdempotency(req, rawBody, key.id, async () => {
    let opts: z.infer<typeof templatizeBodySchema> = {};
    const text = rawBody.toString("utf8").trim();
    if (text !== "") {
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return problem(422, "Validation failed", "The request body must be JSON");
      }
      const parsed = templatizeBodySchema.safeParse(json);
      if (!parsed.success) return zodProblem(parsed.error);
      opts = parsed.data;
    }
    const owned = await requireKeyDocument(key, id);
    if (owned instanceof Response) return owned;
    try {
      const { templateId } = await templatize(db, id, { ...opts, actor: apiActor(key) });
      const detail = (await getDocumentDetail(db, templateId))!;
      return Response.json(toApiDocument(detail.doc, detail.recipients, detail.fields), {
        status: 201,
      });
    } catch (e) {
      return apiError(e);
    }
  });
}
