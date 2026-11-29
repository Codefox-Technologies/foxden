import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { requireLiveActor } from "./access";

/** Days in the activity window, and the length of each sparkline. */
export const PEOPLE_WINDOW_DAYS = 7;

export type PersonStats = {
  id: string;
  name: string;
  email: string;
  role: "admin" | "member";
  /** Assigned to them and not resolved. */
  open: number;
  /** Of those, the visitor has been waiting over an hour. */
  waitingLong: number;
  /** Assigned to them, resolved, last touched inside the window. */
  resolved: number;
  replies: number;
  notes: number;
  /** Replies per day, oldest first, PEOPLE_WINDOW_DAYS long. */
  daily: number[];
  lastActiveAt: string | null;
};

export type AgentStats = {
  /** Conversations the agent holds now. */
  holding: number;
  replies: number;
  handoffs: number;
  daily: number[];
};

export type PeopleOverview = {
  windowDays: number;
  team: { open: number; unassigned: number; waitingLong: number; replies: number };
  people: PersonStats[];
  agent: AgentStats;
};

const n = (value: unknown) => Number(value ?? 0);
const days = (value: unknown): number[] => {
  const list = Array.isArray(value) ? value.map(n) : [];
  return Array.from({ length: PEOPLE_WINDOW_DAYS }, (_, i) => list[i] ?? 0);
};

/**
 * The People page: every active teammate with their load and the last week's
 * work, plus the agent as one more row. Counts only conversations in inboxes
 * the viewer can open, so a member never learns the size of an inbox they are
 * not granted; the teammate list itself is the one the workspace already shows.
 */
export async function getPeopleOverview(db: Database, actor: StaffUser, now = new Date()): Promise<PeopleOverview> {
  const viewer = await requireLiveActor(db, actor);
  const visible = viewer.role === "admin"
    ? sql`true`
    : sql`c.inbox_id in (select inbox_id from inbox_grants where user_id = ${viewer.id}::uuid)`;
  const since = sql`(${now.toISOString()}::timestamptz - make_interval(days => ${PEOPLE_WINDOW_DAYS}))`;
  // Day buckets are UTC days ending today; index 0 is the oldest.
  const bucket = (column: ReturnType<typeof sql>) =>
    sql`(${PEOPLE_WINDOW_DAYS - 1} - (date_trunc('day', ${now.toISOString()}::timestamptz at time zone 'UTC')::date - date_trunc('day', ${column} at time zone 'UTC')::date))`;

  const people = await db.execute(sql`
    select u.id, u.name, u.email, u.role,
      (select count(*) from conversations c where ${visible} and c.assignee_id = u.id and c.status <> 'resolved') as open,
      (select count(*) from conversations c where ${visible} and c.assignee_id = u.id and c.status <> 'resolved'
        and c.waiting_since < ${now.toISOString()}::timestamptz - interval '1 hour') as waiting_long,
      (select count(*) from conversations c where ${visible} and c.assignee_id = u.id and c.status = 'resolved'
        and c.updated_at >= ${since}) as resolved,
      (select count(*) from messages m join conversations c on c.id = m.conversation_id
        where ${visible} and m.author_user_id = u.id and m.kind = 'outgoing' and m.created_at >= ${since}) as replies,
      (select count(*) from messages m join conversations c on c.id = m.conversation_id
        where ${visible} and m.author_user_id = u.id and m.kind = 'note' and m.created_at >= ${since}) as notes,
      (select json_agg(coalesce(d.count, 0) order by g.i) from generate_series(0, ${PEOPLE_WINDOW_DAYS - 1}) g(i)
        left join (
          select ${bucket(sql`m.created_at`)} as i, count(*) as count
          from messages m join conversations c on c.id = m.conversation_id
          where ${visible} and m.author_user_id = u.id and m.kind = 'outgoing' and m.created_at >= ${since}
          group by 1
        ) d on d.i = g.i) as daily,
      (select max(m.created_at) from messages m join conversations c on c.id = m.conversation_id
        where ${visible} and m.author_user_id = u.id) as last_active_at
    from users u
    where u.status = 'active'
    order by u.name, u.id
  `);

  const [agent] = await db.execute(sql`
    select
      (select count(*) from conversations c where ${visible} and c.handled_by = 'agent' and c.status <> 'resolved') as holding,
      (select count(*) from messages m join conversations c on c.id = m.conversation_id
        where ${visible} and m.agent_authored and m.created_at >= ${since}) as replies,
      (select count(*) from audit_events e join conversations c on c.id = e.conversation_id
        where ${visible} and e.action = 'agent_handoff' and e.created_at >= ${since}) as handoffs,
      (select json_agg(coalesce(d.count, 0) order by g.i) from generate_series(0, ${PEOPLE_WINDOW_DAYS - 1}) g(i)
        left join (
          select ${bucket(sql`m.created_at`)} as i, count(*) as count
          from messages m join conversations c on c.id = m.conversation_id
          where ${visible} and m.agent_authored and m.created_at >= ${since}
          group by 1
        ) d on d.i = g.i) as daily
  `);

  const [team] = await db.execute(sql`
    select
      count(*) filter (where c.status <> 'resolved') as open,
      count(*) filter (where c.status <> 'resolved' and c.assignee_id is null and c.handled_by = 'people') as unassigned,
      count(*) filter (where c.status <> 'resolved' and c.waiting_since < ${now.toISOString()}::timestamptz - interval '1 hour') as waiting_long,
      -- The inner alias shadows the outer c, so the same visibility clause applies.
      (select count(*) from messages m join conversations c on c.id = m.conversation_id
        where ${visible} and m.kind = 'outgoing' and m.author_user_id is not null and m.created_at >= ${since}) as replies
    from conversations c
    where ${visible}
  `);

  return {
    windowDays: PEOPLE_WINDOW_DAYS,
    team: { open: n(team?.open), unassigned: n(team?.unassigned), waitingLong: n(team?.waiting_long), replies: n(team?.replies) },
    people: people.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      email: String(row.email),
      role: row.role === "admin" ? "admin" : "member",
      open: n(row.open),
      waitingLong: n(row.waiting_long),
      resolved: n(row.resolved),
      replies: n(row.replies),
      notes: n(row.notes),
      daily: days(row.daily),
      lastActiveAt: row.last_active_at ? new Date(row.last_active_at as string).toISOString() : null,
    })),
    agent: { holding: n(agent?.holding), replies: n(agent?.replies), handoffs: n(agent?.handoffs), daily: days(agent?.daily) },
  };
}
