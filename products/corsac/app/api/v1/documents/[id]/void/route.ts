import { apiActor, requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { toApiDocument } from "@/lib/api/serialize";
import { db } from "@/lib/db/client";
import { getDocumentDetail } from "@/lib/documents/queries";
import { voidDocument } from "@/lib/documents/service";
import { voidDocumentBodySchema } from "./schemas";

/** POST /api/v1/documents/{id}/void — void a live document (spec §4/§8). */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  let reason: string | undefined;
  const text = (await req.text()).trim();
  if (text !== "") {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return problem(422, "Validation failed", "The request body must be JSON");
    }
    const parsed = voidDocumentBodySchema.safeParse(json);
    if (!parsed.success) return zodProblem(parsed.error);
    reason = parsed.data.reason;
  }
  // Templates are never voidable — voiding would stamp lifecycle timestamps
  // (and run the seal pipeline) on a template (spec §4: edit/delete freely).
  const doc = await requireKeyDocument(key, id, "document");
  if (doc instanceof Response) return doc;
  try {
    await voidDocument(db, id, { reason, actor: apiActor(key) });
  } catch (e) {
    return apiError(e);
  }
  const detail = (await getDocumentDetail(db, id))!;
  return Response.json(toApiDocument(detail.doc, detail.recipients, detail.fields), {
    status: 202,
  });
}
