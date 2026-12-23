import type { OutsideShare, OutsideShareOutcome, OutsideSharesRead, OutsideShareStop } from "@codefox/shared/contracts/outside-shares.ts";
import { recordActivity } from "@/lib/activity";
import { getDb } from "@/lib/db";

/**
 * The link's token is never selected. A private meeting is listed with no title and no page, because Admin's
 * Owner may not read it; they can still stop its link.
 */
export async function readOutsideShares(limit: number): Promise<OutsideSharesRead> {
  const db = getDb();
  if (!db) return { entries: [], total: 0 };
  // `expires_at` is ISO text, so it compares as text.
  const rows = await db<{ meeting_id: string; private: boolean; title: string | null; by: string | null; created_at: string; expires_at: string | null; total: number }[]>`
    select l.meeting_id, m.visibility = 'private' as private, m.data ->> 'title' as title, coalesce(nullif(u.name, ''), u.email) as by,
           l.created_at, l.expires_at, count(*) over ()::int as total
      from meeting_share_links l
      join meetings m on m.id = l.meeting_id
      left join users u on u.id = l.created_by
     where l.expires_at is null or l.expires_at > arctic_now()
     order by l.created_at desc, l.meeting_id
     limit ${limit}`;
  const iso = (text: string | null) => (text && !Number.isNaN(Date.parse(text)) ? new Date(text).toISOString() : null);
  const entries: OutsideShare[] = rows.map((row) => ({
    id: row.meeting_id,
    kind: "meeting_link",
    title: row.private ? null : (row.title?.slice(0, 300) || "Untitled meeting"),
    sharedBy: row.by,
    people: null,
    since: iso(row.created_at),
    until: iso(row.expires_at),
    manage: row.private ? null : `/?meeting=${encodeURIComponent(row.meeting_id)}`,
  }));
  return { entries, total: rows[0]?.total ?? 0 };
}

/** Kept in the activity log under the Owner's Arctic account when they have one, else as Arctic's own act. */
export async function stopOutsideShare(stop: OutsideShareStop): Promise<OutsideShareOutcome> {
  if (stop.kind !== "meeting_link") return "refused";
  const db = getDb();
  if (!db) return "already";
  const [gone] = await db<{ org_id: string | null }[]>`
    delete from meeting_share_links l using meetings m
     where l.meeting_id = ${stop.id} and m.id = l.meeting_id
     returning m.org_id`;
  if (!gone) return "already";
  if (gone.org_id) {
    const [actor] = await db<{ id: string }[]>`select id from users where org_id = ${gone.org_id} and lower(email) = ${stop.by.email} and deactivated_at is null`;
    await recordActivity({ orgId: gone.org_id, actorId: actor?.id ?? null, action: "meeting.link_stopped", subjectType: "meeting", subjectId: stop.id });
  }
  return "stopped";
}
