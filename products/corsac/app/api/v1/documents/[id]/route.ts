import { requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { toApiDocument } from "@/lib/api/serialize";
import { db } from "@/lib/db/client";
import { getDocumentDetail } from "@/lib/documents/queries";
import { deleteDraft } from "@/lib/documents/service";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/v1/documents/{id} — document with recipients + fields. */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const owned = await requireKeyDocument(key, id);
  if (owned instanceof Response) return owned;
  const detail = (await getDocumentDetail(db, id))!;
  return Response.json(toApiDocument(detail.doc, detail.recipients, detail.fields));
}

/** DELETE /api/v1/documents/{id} — tombstone a draft (drafts only, spec §8). */
export async function DELETE(req: Request, ctx: Ctx): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const owned = await requireKeyDocument(key, id);
  if (owned instanceof Response) return owned;
  try {
    await deleteDraft(db, id, key.createdBy);
  } catch (e) {
    return apiError(e);
  }
  return new Response(null, { status: 204 });
}
