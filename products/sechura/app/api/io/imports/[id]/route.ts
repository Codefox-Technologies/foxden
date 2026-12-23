import { errorResponse, sessionActor } from "@/lib/io/http";
import { getImport } from "@/lib/io/import";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  try {
    return Response.json(await getImport(actor, (await params).id));
  } catch (e) {
    return errorResponse(e);
  }
}
