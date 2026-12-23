import { requireApiKey, requireKeyDocument, requireUsableTemplate } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { withIdempotency } from "@/lib/api/idempotency";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { toApiDocument } from "@/lib/api/serialize";
import { db } from "@/lib/db/client";
import { getDocumentDetail } from "@/lib/documents/queries";
import { deleteDraft } from "@/lib/documents/service";
import { updateTemplateMeta } from "@/lib/documents/templates";
import { patchTemplateBodySchema } from "./schemas";

type Ctx = { params: Promise<{ id: string }> };

/** An agent's key also reads a template the organisation shares; PATCH and DELETE stay the owner's. */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const usable = await requireUsableTemplate(key, id);
  if (usable instanceof Response) return usable;
  const detail = (await getDocumentDetail(db, id))!;
  return Response.json(toApiDocument(detail.doc, detail.recipients, detail.fields));
}

export async function PATCH(req: Request, ctx: Ctx): Promise<Response> {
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
    const parsed = patchTemplateBodySchema.safeParse(json);
    if (!parsed.success) return zodProblem(parsed.error);
    const owned = await requireKeyDocument(key, id, "template");
    if (owned instanceof Response) return owned;
    await updateTemplateMeta(db, id, parsed.data);
    const detail = (await getDocumentDetail(db, id))!;
    return Response.json(toApiDocument(detail.doc, detail.recipients, detail.fields));
  });
}

/** deleteDraft's drafts-only guard always passes here: a template never gains lifecycle timestamps. */
export async function DELETE(req: Request, ctx: Ctx): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const owned = await requireKeyDocument(key, id, "template");
  if (owned instanceof Response) return owned;
  try {
    await deleteDraft(db, id, key.createdBy);
  } catch (e) {
    return apiError(e);
  }
  return new Response(null, { status: 204 });
}
