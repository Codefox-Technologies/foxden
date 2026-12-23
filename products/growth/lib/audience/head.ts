import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { contactName } from "./contacts";
import { segmentScope } from "./rules/scope";

/** The last seven days count today, and answer that first day, so the sentence's link shows the same people. */
export async function peopleFigures(dbx: DbOrTx): Promise<{ contacts: number; joined: number; joinedFrom: string; segments: number; topics: number; doNotMail: number }> {
  const [row] = (await dbx.execute(sql`
    SELECT
      (SELECT count(*)::int FROM contacts WHERE archived_at IS NULL) AS contacts,
      (SELECT count(*)::int FROM contacts WHERE archived_at IS NULL AND created_at >= ((now() AT TIME ZONE 'UTC')::date - 6)::timestamp AT TIME ZONE 'UTC') AS joined,
      to_char((now() AT TIME ZONE 'UTC')::date - 6, 'YYYY-MM-DD') AS joined_from,
      (SELECT count(*)::int FROM segments WHERE archived_at IS NULL) AS segments,
      (SELECT count(*)::int FROM topics WHERE archived_at IS NULL) AS topics,
      (SELECT count(*)::int FROM suppressions WHERE removed_at IS NULL) AS do_not_mail`)) as unknown as Array<{
    contacts: number;
    joined: number;
    joined_from: string;
    segments: number;
    topics: number;
    do_not_mail: number;
  }>;
  return {
    contacts: row?.contacts ?? 0,
    joined: row?.joined ?? 0,
    joinedFrom: row?.joined_from ?? "",
    segments: row?.segments ?? 0,
    topics: row?.topics ?? 0,
    doNotMail: row?.do_not_mail ?? 0,
  };
}

export function peopleCounts(f: Awaited<ReturnType<typeof peopleFigures>>): Record<string, number> {
  return { "/contacts": f.contacts, "/segments": f.segments, "/topics": f.topics, "/do-not-mail": f.doNotMail };
}

export async function segmentFaces(dbx: DbOrTx, ids: readonly string[], per = 4): Promise<Map<string, Array<{ id: string; name: string }>>> {
  const faces = new Map<string, Array<{ id: string; name: string }>>();
  await Promise.all(
    ids.map(async (id) => {
      const scope = await segmentScope(dbx, id);
      if ("error" in scope) return;
      const rows = (await dbx.execute(sql`
        SELECT c.id, c.email, c.first_name, c.last_name FROM contacts c
        WHERE ${scope.where}
        ORDER BY c.created_at DESC, c.id DESC LIMIT ${per}`)) as unknown as Array<{ id: string; email: string; first_name: string | null; last_name: string | null }>;
      faces.set(id, rows.map((r) => ({ id: r.id, name: contactName({ firstName: r.first_name, lastName: r.last_name, email: r.email }) })));
    }),
  );
  return faces;
}
