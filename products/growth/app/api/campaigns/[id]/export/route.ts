import { requireApiUser } from "@/lib/auth/require";
import { exportable, recordResultsExport, resultsLines } from "@/lib/campaigns/results";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** For a person who can manage Growth. Streamed a page at a time. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await params;
  const db = getDb();
  const campaign = await exportable(db, user, id);
  if ("error" in campaign) return Response.json({ error: campaign.error }, { status: campaign.error.startsWith("Only") ? 403 : 404 });
  const lines = resultsLines(db, id);
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await lines.next();
        if (done) {
          await recordResultsExport(db, user, id, value);
          controller.close();
        } else controller.enqueue(encoder.encode(value));
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel() {
      await lines.return(0);
    },
  });
  const day = new Date().toISOString().slice(0, 10);
  return new Response(body, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="campaign-results-${day}.csv"`, "cache-control": "no-store" },
  });
}
