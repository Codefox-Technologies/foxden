import { requireApiUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { listMentions, type MentionRow } from "@/lib/listening/mentions";
import { mentionsCsv, mentionsFilterOf } from "@/lib/listening/mentions-view";
import { getListeningSettings } from "@/lib/listening/settings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** At most this many mentions in one export: a period's worth for any install within the keeping rules. */
const EXPORT_MAX = 20_000;

/**
 * What was written and who wrote it is left out when Settings, Listening says so, always for a source whose
 * terms set a keeping rule, and past the keeping time. A news row credits the GDELT Project, as its terms ask.
 */
export async function GET(req: Request): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const q = Object.fromEntries(new URL(req.url).searchParams.entries());
  const db = getDb();
  const { exportLeaveOutWho } = await getListeningSettings(db);
  const { filter } = mentionsFilterOf({ ...q, cursor: undefined });
  const rows: MentionRow[] = [];
  const items = new Map<string, string>();
  let after: string | null = null;
  do {
    const page = await listMentions(db, { ...filter, after, limit: 200 });
    if (page === "bad_cursor") break;
    rows.push(...page.rows);
    for (const [k, v] of page.items) items.set(k, v);
    after = page.next;
  } while (after && rows.length < EXPORT_MAX);
  const day = new Date().toISOString().slice(0, 10);
  return new Response(await mentionsCsv(db, rows.slice(0, EXPORT_MAX), items, { leaveOutWho: exportLeaveOutWho }), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="mentions-${day}.csv"`, "cache-control": "no-store" },
  });
}
