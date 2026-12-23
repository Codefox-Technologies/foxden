import { filterFromParams, resolveFilter } from "@/lib/audience/contacts";
import { exportLines, exportRefusal, recordExport } from "@/lib/audience/export";
import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** For a person who can manage Growth. Streamed a page at a time. */
export async function GET(req: Request): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const no = exportRefusal(user);
  if (no) return Response.json({ error: no }, { status: 403 });
  const db = getDb();
  const filter = await resolveFilter(db, filterFromParams(Object.fromEntries(new URL(req.url).searchParams)).filter);
  if ("error" in filter) return Response.json({ error: filter.error }, { status: 404 });
  const lines = exportLines(db, filter, (count) => recordExport(db, user, count));
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await lines.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(value));
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel() {
      await lines.return(undefined);
    },
  });
  const day = new Date().toISOString().slice(0, 10);
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="contacts-${day}.csv"`,
      "cache-control": "no-store",
    },
  });
}
