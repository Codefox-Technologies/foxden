import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { openReportExport } from "@/lib/reports/csv";
import { openReport } from "@/lib/reports/reports";
import { viewerAsks } from "@/lib/reports/view";
import { REPORT_REFUSE } from "@/lib/reports/words";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** For whoever may open the report; one that names people is a manager's to export, as contacts are. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await params;
  const db = getDb();
  const query = Object.fromEntries(new URL(req.url).searchParams);
  const r = await openReport(db, user, id);
  if ("error" in r) return Response.json({ error: r.error }, { status: r.error === REPORT_REFUSE.notFound(id) ? 404 : 403 });
  const file = await openReportExport(db, user, id, viewerAsks(r, query));
  if ("error" in file) return Response.json({ error: file.error }, { status: 403 });
  const { lines } = file;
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
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${file.filename}"`,
      "cache-control": "no-store",
    },
  });
}
