import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { readableCard } from "@/lib/core/card/access";
import { listRenderedDocuments } from "@/lib/documents/read";
import { listTemplates } from "@/lib/documents/templates";
import { latestRequest, requestRender } from "@/lib/documents/render";
import { errorResponse, jsonBody, sessionActor } from "@/lib/io/http";

/** Only documents the signed-in person can fully read. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const recordId = (await params).id;
  try {
    return Response.json(await withReadSnapshot(async (tx) => {
      const documents = await listRenderedDocuments(tx, actor, recordId);
      // The record is readable (listRenderedDocuments checked): offer its type's templates.
      const { defs } = await readableCard(tx, actor, recordId);
      const templates = (await listTemplates(tx, actor, { objectTypeId: defs.id }))
        .filter((t) => t.currentVersion > 0).map((t) => ({ id: t.id, name: t.name }));
      return { documents, templates, request: templates.length ? await latestRequest(tx, actor, recordId) : null };
    }));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const body = await jsonBody(req, 4096);
  if (body instanceof Response) return body;
  const recordId = (await params).id;
  try {
    const templateId = (body as { template?: unknown } | null)?.template;
    return Response.json(await withCommandTx((tx) => requestRender({ tx, actor }, { recordId, templateId })), { status: 202 });
  } catch (e) {
    return errorResponse(e);
  }
}
