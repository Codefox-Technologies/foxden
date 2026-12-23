import { recordSla } from "@/lib/cfg/read";
import { withReadSnapshot } from "@/lib/db/tx";
import { errorResponse, sessionActor } from "@/lib/io/http";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const recordId = (await params).id;
  try {
    return Response.json({ clocks: await withReadSnapshot((tx) => recordSla(tx, actor, recordId)) });
  } catch (e) {
    return errorResponse(e);
  }
}
