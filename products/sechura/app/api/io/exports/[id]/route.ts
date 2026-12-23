import { getExport } from "@/lib/io/export-jobs";
import { errorResponse, sessionActor } from "@/lib/io/http";

/** Only for the person who asked for it. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  try {
    return Response.json(await getExport(actor, (await params).id), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
