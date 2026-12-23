import type { ViewDefinition } from "@/lib/io/export";
import { requestExport } from "@/lib/io/export-jobs";
import { errorResponse, jsonBody, sessionActor } from "@/lib/io/http";

/**
 * The worker builds the file: poll GET /api/io/exports/<id> until it is done, then follow its signed
 * `downloadUrl`.
 */
export async function POST(req: Request, { params }: { params: Promise<{ board: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
  const b = (body ?? {}) as { format?: unknown; view?: Partial<ViewDefinition>; name?: unknown };
  const view: ViewDefinition = {
    filter: b.view?.filter ?? null, sort: Array.isArray(b.view?.sort) ? b.view.sort : [],
    groupBy: b.view?.groupBy ?? null, columns: Array.isArray(b.view?.columns) ? b.view.columns : [],
    ...(b.view?.kanban ? { kanban: b.view.kanban } : {}),
  };
  try {
    const job = await requestExport(actor, {
      board: (await params).board, view, format: b.format as "csv" | "xlsx", name: typeof b.name === "string" ? b.name : undefined,
    });
    return Response.json(job, { status: 202 });
  } catch (e) {
    return errorResponse(e);
  }
}
