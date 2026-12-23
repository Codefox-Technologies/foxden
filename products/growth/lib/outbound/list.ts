import { eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { outreachMailboxes, users, type SequenceState } from "@/lib/db/schema";
import type { SequenceDefinition } from "./definition";
import { meetingsBooked, noMeetings, type MeetingsFrom } from "./meetings";
import { HUMAN_REPLY } from "./results";

export interface SequenceListRow {
  id: string;
  name: string;
  state: SequenceState;
  waiting: boolean;
  definition: SequenceDefinition | null;
  inNow: number;
  replied: number;
  /** Each person's once, wherever booked (`./meetings.ts`). */
  booked: number;
  meetings: MeetingsFrom;
  stopped: number;
  senders: string[];
  updatedAt: Date;
}

export async function sequenceRows(dbx: DbOrTx, opts: { archived?: boolean } = {}): Promise<SequenceListRow[]> {
  const rows = (await dbx.execute(sql`
    SELECT s.id, s.name, s.state, s.updated_at,
      w.definition, (w.state = 'waiting') AS waiting,
      coalesce(e.in_now, 0) AS in_now, coalesce(e.replied, 0) AS replied, coalesce(e.stopped, 0) AS stopped
    FROM sequences s
    LEFT JOIN LATERAL (
      SELECT v.definition, v.state FROM sequence_versions v
      WHERE v.sequence_id = s.id AND v.state IN ('draft', 'waiting', 'live')
      ORDER BY (v.state IN ('draft', 'waiting')) DESC LIMIT 1
    ) w ON true
    LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE state IN ('waiting', 'active', 'paused'))::int AS in_now,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM outreach_messages m WHERE m.enrolment_id = enrolments.id AND ${HUMAN_REPLY}))::int AS replied,
        count(*) FILTER (WHERE state = 'stopped')::int AS stopped
      FROM enrolments WHERE sequence_id = s.id
    ) e ON true
    WHERE ${opts.archived ? sql`s.state = 'archived'` : sql`s.state <> 'archived'`}
    ORDER BY s.updated_at DESC, s.id DESC`)) as unknown as Array<{
    id: string;
    name: string;
    state: SequenceState;
    updated_at: string | Date;
    definition: SequenceDefinition | null;
    waiting: boolean | null;
    in_now: number;
    replied: number;
    stopped: number;
  }>;
  const meetings = await meetingsBooked(dbx, rows.map((r) => r.id));
  const boxes = [...new Set(rows.flatMap((r) => r.definition?.mailbox_ids ?? []))];
  const owners = boxes.length
    ? new Map(
        (await dbx.select({ id: outreachMailboxes.id, name: users.name }).from(outreachMailboxes).innerJoin(users, eq(users.id, outreachMailboxes.ownerId)).where(inArray(outreachMailboxes.id, boxes))).map((r) => [
          r.id,
          r.name ?? "A member",
        ]),
      )
    : new Map<string, string>();
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    state: r.state,
    waiting: r.waiting === true,
    definition: r.definition,
    inNow: r.in_now,
    replied: r.replied,
    booked: meetings.get(r.id)?.total ?? 0,
    meetings: meetings.get(r.id) ?? noMeetings(),
    stopped: r.stopped,
    senders: [...new Set((r.definition?.mailbox_ids ?? []).flatMap((b) => (owners.has(b) ? [owners.get(b)!] : [])))],
    updatedAt: new Date(r.updated_at),
  }));
}

export async function activeMailboxCount(dbx: DbOrTx): Promise<number> {
  const [row] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM outreach_mailboxes WHERE state = 'active' AND removed_at IS NULL`)) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
}
