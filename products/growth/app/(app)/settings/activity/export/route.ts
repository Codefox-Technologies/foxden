import { activityPage } from "@/lib/audit/read";
import { HEAD } from "@/lib/brand/head";
import { canManage, requireApiUser } from "@/lib/auth/require";
import { privacyWhere, RECORD_CSV_HEAD, recordCsvLine } from "@/lib/compliance/record";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** At most this many entries in one export. */
const EXPORT_MAX = 50_000;

/** The log's Privacy entries, streamed a page at a time and never stored. For a person who can manage Growth. */
export async function GET(): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  if (!canManage(user)) return Response.json({ error: `Only a person who can manage ${HEAD.name} reads the activity log.` }, { status: 403 });
  const where = privacyWhere();
  const db = getDb();
  const encoder = new TextEncoder();
  let after: string | null = null;
  let sent = 0;
  let started = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!started) {
        started = true;
        controller.enqueue(encoder.encode(RECORD_CSV_HEAD));
        return;
      }
      const page = await activityPage(db, { after, where, limit: 500 });
      controller.enqueue(encoder.encode(page.entries.map(recordCsvLine).join("")));
      sent += page.entries.length;
      after = page.next;
      if (!page.more || !after || sent >= EXPORT_MAX) controller.close();
    },
  });
  const day = new Date().toISOString().slice(0, 10);
  return new Response(stream, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="privacy-record-${day}.csv"`, "Cache-Control": "no-store" } });
}
