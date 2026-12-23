import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { errorResponse, jsonBody, sessionActor } from "@/lib/io/http";
import { libraryLink, readPage, type PageShown, type Unanswered } from "@/lib/suite/library";
import { screenPresence } from "@/lib/suite/presence";
import { addRecordPage, listRecordPages, removeRecordPage } from "@/lib/suite/record-pages";

export const dynamic = "force-dynamic";

/** A linked page as the card draws it: the page, one this person may not see, or one nobody answered for. */
type PageRow = PageShown | { ref: string; hidden: true } | { ref: string; unanswered: Unanswered };

/**
 * Each page as the signed-in person may see it in Library now. `{ linked: false }` on a server with no Library
 * to ask.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const link = libraryLink();
  if (!link) return Response.json({ linked: false });
  try {
    const { refs, canEdit } = await withReadSnapshot(async (tx) => listRecordPages(tx, actor, (await params).id));
    // Library is asked after the snapshot is closed: a slow peer never holds a transaction open.
    const reader = { id: actor.principal.id, presence: refs.length ? await screenPresence() : undefined };
    const pages = await Promise.all(refs.map(async (ref): Promise<PageRow> => {
      const page = await readPage(link, reader, ref);
      return page === null ? { ref, hidden: true } : typeof page === "string" ? { ref, unanswered: page } : page;
    }));
    return Response.json({ linked: true, canEdit, pages }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const body = await jsonBody(req, 4096);
  if (body instanceof Response) return body;
  try {
    const recordId = (await params).id;
    await withCommandTx((tx) => addRecordPage(tx, actor, { recordId, ref: (body as { ref?: unknown } | null)?.ref }));
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await sessionActor(req);
  if (actor instanceof Response) return actor;
  const body = await jsonBody(req, 4096);
  if (body instanceof Response) return body;
  try {
    const recordId = (await params).id;
    await withCommandTx((tx) => removeRecordPage(tx, actor, { recordId, ref: (body as { ref?: unknown } | null)?.ref }));
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
