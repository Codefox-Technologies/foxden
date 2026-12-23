import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { requireLiveActor } from "./access";

/** The three windows the period control offers. */
const OVERVIEW_PERIODS = ["today", "7d", "30d"] as const;
export type OverviewPeriod = (typeof OVERVIEW_PERIODS)[number];

export const overviewInputSchema = z.object({
  period: z.enum(OVERVIEW_PERIODS).optional(),
  inboxId: z.string().uuid().optional(),
}).strict();

const OVERVIEW_TREND_DAYS = 14;

export type OverviewQueue = {
  /** Not resolved, whoever holds it. */
  open: number;
  /** Not resolved, nobody holding it, and not the agent's. */
  unassigned: number;
  /** Not resolved and nothing has been said back yet — the first-reply queue. */
  awaitingFirstReply: number;
  withAgent: number;
  /** The longest-unanswered visitor's clock, null when nobody is waiting. */
  oldestWaitingSince: string | null;
};

type OverviewThroughput = {
  opened: number;
  resolved: number;
  /** Medians, in seconds. One conversation left open over a weekend ruins a mean. */
  medianFirstReplySeconds: number | null;
  medianResolutionSeconds: number | null;
};

export type OverviewTrendDay = { day: string; opened: number; resolved: number };
/** "web" or "whatsapp" today; left a string so a third connector needs no migration here. */
export type OverviewChannel = { channel: string; conversations: number };
type OverviewTeammate = { id: string; name: string; open: number; resolved: number };
type OverviewAgent = { draftsProposed: number; draftsSent: number; autoReplies: number; handoffs: number };

export type CulpeoOverview = {
  period: OverviewPeriod;
  inboxId: string | null;
  total: number;
  queue: OverviewQueue;
  throughput: OverviewThroughput;
  trend: OverviewTrendDay[];
  channels: OverviewChannel[];
  /** Outgoing messages written from a Slack thread in the period (lib/slack/relay.ts). */
  slackReplies: number;
  people: OverviewTeammate[];
  agent: OverviewAgent;
};

const DAY_MS = 86_400_000;
const n = (value: unknown) => Number(value ?? 0);
const seconds = (value: unknown) => (value === null || value === undefined ? null : Math.max(0, Math.round(Number(value))));
const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);

/** Midnight UTC of the day `at` falls in. */
function utcMidnight(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

/** UTC, because the trend's buckets are UTC days and this product has no time zone setting. */
function periodStart(period: OverviewPeriod, now: Date): Date {
  if (period === "today") return utcMidnight(now);
  return new Date(now.getTime() - (period === "7d" ? 7 : 30) * DAY_MS);
}

/** The trend's columns, oldest first, as `YYYY-MM-DD`; the last is `now`'s UTC day. */
function trendDates(now: Date, days = OVERVIEW_TREND_DAYS): string[] {
  const last = utcMidnight(now).getTime();
  return Array.from({ length: days }, (_, i) => new Date(last - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10));
}

/**
 * Scoped exactly as the inbox list is (`listConversations`): a member must not learn the size of an inbox they cannot
 * open by reading a total.
 */
export async function getCulpeoOverview(
  db: Database,
  actor: StaffUser,
  filter: { period?: OverviewPeriod; inboxId?: string } = {},
  now = new Date(),
): Promise<CulpeoOverview> {
  const viewer = await requireLiveActor(db, actor);
  const period = filter.period ?? "7d";
  const inboxId = filter.inboxId ?? null;

  const visible = viewer.role === "admin"
    ? sql`true`
    : sql`c.inbox_id in (select inbox_id from inbox_grants where user_id = ${viewer.id}::uuid)`;
  // Every subquery below aliases its conversations table `c`, so the inner
  // alias shadows the outer one and this clause applies to each in turn.
  const scope = sql`${visible}${inboxId ? sql` and c.inbox_id = ${inboxId}::uuid` : sql.empty()}`;
  const since = sql`${periodStart(period, now).toISOString()}::timestamptz`;
  const trendSince = sql`${new Date(utcMidnight(now).getTime() - (OVERVIEW_TREND_DAYS - 1) * DAY_MS).toISOString()}::timestamptz`;

  // Resolution has no column, so it is read from the audit row `updateConversation` writes. `fromStatus` is checked
  // too: saving an already-resolved conversation writes the same action and is not a second resolution.
  const resolvedEvent = sql`e.action = 'conversation_updated'
    and e.details ->> 'toStatus' = 'resolved' and e.details ->> 'fromStatus' <> 'resolved'`;
  // Day buckets are UTC days ending today; index 0 is the oldest column.
  const bucket = (column: ReturnType<typeof sql>) =>
    sql`(${OVERVIEW_TREND_DAYS - 1} - (date_trunc('day', ${now.toISOString()}::timestamptz at time zone 'UTC')::date - date_trunc('day', ${column} at time zone 'UTC')::date))`;

  const [totals] = await db.execute(sql`
    select
      (select count(*) from conversations c where ${scope}) as total,
      (select count(*) from conversations c where ${scope} and c.status <> 'resolved') as open,
      (select count(*) from conversations c where ${scope} and c.status <> 'resolved'
        and c.assignee_id is null and c.handled_by = 'people') as unassigned,
      -- Every reply is kind 'outgoing', whoever wrote it: staff, Slack relay and
      -- the agent all insert that kind, so "nothing said back yet" is one test.
      (select count(*) from conversations c where ${scope} and c.status <> 'resolved'
        and not exists (select 1 from messages m where m.conversation_id = c.id and m.kind = 'outgoing')) as awaiting_first_reply,
      (select count(*) from conversations c where ${scope} and c.status <> 'resolved' and c.handled_by = 'agent') as with_agent,
      (select min(c.waiting_since) from conversations c where ${scope} and c.status <> 'resolved') as oldest_waiting_since,
      (select count(*) from conversations c where ${scope} and c.created_at >= ${since}) as opened,
      (select count(*) from audit_events e join conversations c on c.id = e.conversation_id
        where ${scope} and ${resolvedEvent} and e.created_at >= ${since}) as resolved,
      (select percentile_cont(0.5) within group (order by extract(epoch from (f.first_reply - c.created_at))::float8)
        from conversations c
        join lateral (
          select min(m.created_at) as first_reply from messages m
          where m.conversation_id = c.id and m.kind = 'outgoing'
        ) f on true
        where ${scope} and c.created_at >= ${since} and f.first_reply is not null) as median_first_reply,
      -- Measured from the conversation's own start, per resolution: a conversation
      -- reopened and resolved twice contributes twice, each time its whole age,
      -- because that is how long the customer had been in the system.
      (select percentile_cont(0.5) within group (order by extract(epoch from (e.created_at - c.created_at))::float8)
        from audit_events e join conversations c on c.id = e.conversation_id
        where ${scope} and ${resolvedEvent} and e.created_at >= ${since}) as median_resolution,
      (select count(*) from ai_runs r join conversations c on c.id = r.conversation_id
        where ${scope} and r.kind = 'reply' and r.origin = 'staff' and r.created_at >= ${since}) as drafts_proposed,
      (select count(*) from ai_runs r join conversations c on c.id = r.conversation_id
        where ${scope} and r.kind = 'reply' and r.origin = 'staff' and r.state = 'sent' and r.created_at >= ${since}) as drafts_sent,
      (select count(*) from ai_runs r join conversations c on c.id = r.conversation_id
        where ${scope} and r.kind = 'reply' and r.origin = 'agent' and r.state = 'sent' and r.created_at >= ${since}) as auto_replies,
      (select count(*) from audit_events e join conversations c on c.id = e.conversation_id
        where ${scope} and e.action = 'agent_handoff' and e.created_at >= ${since}) as handoffs,
      (select count(*) from messages m join conversations c on c.id = m.conversation_id
        where ${scope} and m.source = 'slack' and m.kind = 'outgoing' and m.created_at >= ${since}) as slack_replies
  `);

  const trend = await db.execute(sql`
    select g.i as i, coalesce(o.count, 0) as opened, coalesce(r.count, 0) as resolved
    from generate_series(0, ${OVERVIEW_TREND_DAYS - 1}) g(i)
    left join (
      select ${bucket(sql`c.created_at`)} as i, count(*) as count from conversations c
      where ${scope} and c.created_at >= ${trendSince} group by 1
    ) o on o.i = g.i
    left join (
      select ${bucket(sql`e.created_at`)} as i, count(*) as count
      from audit_events e join conversations c on c.id = e.conversation_id
      where ${scope} and ${resolvedEvent} and e.created_at >= ${trendSince} group by 1
    ) r on r.i = g.i
    order by g.i
  `);

  // A lateral taking one row, because a join would count a conversation once per identity if a contact holds two in
  // one inbox. `coalesce` covers a row seeded without an identity, which is a web chat.
  const channels = await db.execute(sql`
    select coalesce(ci.channel, 'web') as channel, count(*) as conversations
    from conversations c
    left join lateral (
      select ci.channel from channel_identities ci
      where ci.inbox_id = c.inbox_id and ci.contact_id = c.contact_id
      order by ci.created_at, ci.id limit 1
    ) ci on true
    where ${scope} and c.created_at >= ${since}
    group by 1
    order by 2 desc, 1
  `);

  // Busiest first.
  const people = await db.execute(sql`
    select u.id, u.name,
      (select count(*) from conversations c where ${scope} and c.assignee_id = u.id and c.status <> 'resolved') as open,
      (select count(*) from audit_events e join conversations c on c.id = e.conversation_id
        where ${scope} and ${resolvedEvent} and e.actor_user_id = u.id and e.created_at >= ${since}) as resolved
    from users u
    where u.status = 'active'
    order by 3 desc, 4 desc, u.name
  `);

  const days = trendDates(now);
  return {
    period,
    inboxId,
    total: n(totals?.total),
    queue: {
      open: n(totals?.open),
      unassigned: n(totals?.unassigned),
      awaitingFirstReply: n(totals?.awaiting_first_reply),
      withAgent: n(totals?.with_agent),
      oldestWaitingSince: iso(totals?.oldest_waiting_since),
    },
    throughput: {
      opened: n(totals?.opened),
      resolved: n(totals?.resolved),
      medianFirstReplySeconds: seconds(totals?.median_first_reply),
      medianResolutionSeconds: seconds(totals?.median_resolution),
    },
    // Keyed on the bucket the row carries rather than its position, so a column
    // can never end up labelled with another day's date.
    trend: trend.map((row) => ({ day: days[n(row.i)] ?? "", opened: n(row.opened), resolved: n(row.resolved) })),
    channels: channels.map((row) => ({ channel: String(row.channel), conversations: n(row.conversations) })),
    slackReplies: n(totals?.slack_replies),
    people: people
      .map((row) => ({ id: String(row.id), name: String(row.name), open: n(row.open), resolved: n(row.resolved) }))
      // A teammate holding nothing and resolving nothing is a row of zeros.
      .filter((person) => person.open > 0 || person.resolved > 0),
    agent: {
      draftsProposed: n(totals?.drafts_proposed),
      draftsSent: n(totals?.drafts_sent),
      autoReplies: n(totals?.auto_replies),
      handoffs: n(totals?.handoffs),
    },
  };
}
