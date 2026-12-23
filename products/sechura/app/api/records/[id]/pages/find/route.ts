import { withReadSnapshot } from "@/lib/db/tx";
import { errorResponse, sessionActor } from "@/lib/io/http";
import { findPages, libraryLink } from "@/lib/suite/library";
import { screenPresence } from "@/lib/suite/presence";
import { listRecordPages } from "@/lib/suite/record-pages";

export const dynamic = "force-dynamic";

/** Library is asked as the signed-in person; nothing is stored. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const link = libraryLink();
  if (!link) return Response.json({ pages: [] });
  try {
    // The picker is the record's: a person who cannot read the record searches nothing through it.
    await withReadSnapshot(async (tx) => listRecordPages(tx, actor, (await params).id));
    const found = await findPages(link, { id: actor.principal.id, presence: await screenPresence() }, new URL(req.url).searchParams.get("q") ?? "");
    return Response.json(found, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
