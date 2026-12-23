import { errorResponse, sessionActor } from "@/lib/io/http";
import { startImport } from "@/lib/io/import";

/** Safe to repeat. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  try {
    return Response.json(await startImport(actor, (await params).id));
  } catch (e) {
    return errorResponse(e);
  }
}
