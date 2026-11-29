import { apiActor, requireApiKey, requireUsableTemplate } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { withIdempotency } from "@/lib/api/idempotency";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { toApiDocument } from "@/lib/api/serialize";
import { db } from "@/lib/db/client";
import { getDocumentDetail } from "@/lib/documents/queries";
import { instantiate } from "@/lib/documents/templates";
import { instantiateBodySchema } from "./schemas";

/**
 * POST /api/v1/templates/{id}/documents — instantiate (spec §4/§8): one
 * transaction deep-copies the template into a fresh draft with roles bound,
 * fresh signing tokens, prefill applied, and a templateId back-ref. An agent's
 * key may instantiate a template the organisation shares (0033); the draft is
 * the key creator's either way.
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
    const parsed = instantiateBodySchema.safeParse(json);
    if (!parsed.success) return zodProblem(parsed.error);
    // /templates-namespace rule: a non-template id is nonexistent here.
    const doc = await requireUsableTemplate(key, id);
    if (doc instanceof Response) return doc;
    try {
      const created = await instantiate(db, id, { ownerId: key.createdBy, ...parsed.data, actor: apiActor(key) });
      const detail = (await getDocumentDetail(db, created.id))!;
      return Response.json(toApiDocument(detail.doc, detail.recipients, detail.fields), {
        status: 201,
      });
    } catch (e) {
      return apiError(e);
    }
  });
}
