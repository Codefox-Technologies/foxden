import { errorResponse, jsonBody, sessionActor } from "@/lib/io/http";
import { dryRunImport } from "@/lib/io/import";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
  try {
    return Response.json(await dryRunImport(actor, (await params).id, (body as { mapping?: unknown })?.mapping));
  } catch (e) {
    return errorResponse(e);
  }
}
