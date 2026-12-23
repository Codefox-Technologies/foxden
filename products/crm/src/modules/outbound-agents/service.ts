import { and, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { businessDaysAgo, parseBusinessInstant } from "@/common/business-days";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { activities, companies, companyAliases, contacts, deals, leads, users } from "@/db/schema";
import { activitySourceKey } from "@/lib/activity-source";
import { parseAgentNote, type AgentNote } from "@/lib/agent-notes";
import { clip } from "@/lib/clip";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import {
  POST_UNCONFIRMED,
  slackClient,
  SlackError,
  type SlackClient,
  type SlackMessage,
  type SlackUser,
} from "@/modules/integrations/slack/client";
import { renameLead } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";
import { isTestLead } from "@/modules/test-records/service";
import {
  classifyPost,
  escapeMrkdwn,
  leadIdsIn,
  mentionedUsers,
  namesCompany,
  plainText,
  saysFromFennec,
  type PostKind,
} from "./posts";

/**
 * Slack text and the agents' notes are other people's words: they come back as data, and every caller must
 * hand them on marked as such.
 */

export class OutboundAgentsError extends Error {}

const NOT_CONNECTED =
  "The outbound agents' Slack channel is not connected: a manager sets SLACK_BOT_TOKEN and OUTBOUND_SLACK_CHANNEL on the box.";

interface OutboundSlack {
  slack: SlackClient;
  channel: string;
  /** This instance's origin, which the team's lead links start with. */
  appOrigin: string;
}

/** The configured channel, or null while either variable is unset (`features.outboundAgents`). */
function outboundSlack(): OutboundSlack | null {
  const e = env();
  if (!e.SLACK_BOT_TOKEN || !e.OUTBOUND_SLACK_CHANNEL) return null;
  return {
    slack: slackClient({ token: e.SLACK_BOT_TOKEN, origin: e.SLACK_API_ORIGIN }),
    channel: e.OUTBOUND_SLACK_CHANNEL,
    appOrigin: e.APP_ORIGIN,
  };
}

interface Deps {
  slack?: OutboundSlack | null;
  now?: Date;
}

const connection = (deps: Deps): OutboundSlack => {
  const out = deps.slack === undefined ? outboundSlack() : deps.slack;
  if (!out) throw new OutboundAgentsError(NOT_CONNECTED);
  return out;
};

const leadNotFound = async (db: DbOrTx) => renameLead("Lead not found.", (await getSettings(db)).leadNoun);

/** A lead's company is its own, else its person's (as `isTestLead` reads it). */
const leadCompanyId = sql<string | null>`coalesce(${leads.companyId}, ${contacts.companyId})`;

interface AgentPostAuthor {
  name: string;
  isBot: boolean;
}

interface AgentReply {
  ts: string;
  at: string;
  author: AgentPostAuthor;
  text: string;
}

interface AgentPost {
  /** Slack's id for the post. */
  ts: string;
  at: string;
  kind: PostKind;
  author: AgentPostAuthor;
  /** From Fennec's own record, never from the text, which any bot in the channel can write. */
  viaFennec?: { userId: string; name: string };
  /** Cut at 2,000 characters in a list (`ts` reads one whole). */
  text: string;
  permalink: string | null;
  /** On this instance only. */
  leadIds: string[];
  replyCount: number;
  /** Under a post that links a lead: its newest 10, each cut at 1,000 characters. */
  replies?: AgentReply[];
}

interface AgentPostsInput {
  /** A business date (YYYY-MM-DD) or a time; default 14 days before `until`, at business midnight. */
  since?: string;
  /** A business date (the whole day counts) or a time; default now. */
  until?: string;
  query?: string;
  leadId?: string;
  companyId?: string;
  kinds?: PostKind[];
  limit?: number;
  /** One post, by its ts, with its text whole; the window and the filters do not apply. */
  ts?: string;
}

const DEFAULT_DAYS = 14;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
/**
 * Ten pages of 200 is 2,000 posts; past that the answer says `truncated` and a narrower window reads the
 * rest.
 */
const MAX_PAGES = 10;
/** Slack calls made at once for names, permalinks and threads: Slack rate limits each method. */
const AT_ONCE = 8;
/**
 * Slack takes 40,000 characters a message, so an uncut answer can be millions, which a client cuts
 * silently. Posts and replies are cut, a thread keeps its newest ten (replyCount counts them all), and the
 * whole answer stops at about 25,000 tokens, with `truncated`.
 */
const POST_TEXT_MAX = 2_000;
const REPLY_TEXT_MAX = 1_000;
const REPLIES_SHOWN = 10;
const RESULT_MAX = 100_000;

/** Joins, file posts and broadcasts are posts; a topic change or a member joining is not. */
const POSTS = new Set<string | undefined>([undefined, "bot_message", "thread_broadcast", "file_share", "me_message"]);

const slackTs = (at: Date) => (at.getTime() / 1000).toFixed(6);
const isoOf = (ts: string) => new Date(Number(ts) * 1000).toISOString();

function instant(name: string, value: string, bound: "start" | "end"): Date {
  const at = parseBusinessInstant(value, bound);
  if (!at) throw new OutboundAgentsError(`${name} must be a date written YYYY-MM-DD, or a time such as 2026-10-06T09:00.`);
  return at;
}

/** `fn` over `items`, AT_ONCE at a time. */
async function inBatches<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += AT_ONCE) out.push(...(await Promise.all(items.slice(i, i + AT_ONCE).map(fn))));
  return out;
}

async function companyNames(db: DbOrTx, companyId: string): Promise<string[]> {
  const [company] = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId)).limit(1);
  if (!company) return [];
  const aliases = await db
    .select({ alias: companyAliases.alias })
    .from(companyAliases)
    .where(eq(companyAliases.companyId, companyId));
  return [company.name, ...aliases.map((a) => a.alias)];
}

async function postScope(
  db: DbOrTx,
  input: AgentPostsInput,
): Promise<{ leadIds: Set<string>; names: string[] } | null> {
  if (input.leadId && input.companyId) throw new OutboundAgentsError("Send leadId or companyId, not both.");
  if (input.leadId) {
    const [lead] = await db
      .select({ id: leads.id, companyId: leadCompanyId })
      .from(leads)
      .innerJoin(contacts, eq(contacts.id, leads.contactId))
      .where(eq(leads.id, input.leadId))
      .limit(1);
    if (!lead) throw new OutboundAgentsError(await leadNotFound(db));
    return { leadIds: new Set([lead.id]), names: lead.companyId ? await companyNames(db, lead.companyId) : [] };
  }
  if (input.companyId) {
    const names = await companyNames(db, input.companyId);
    if (names.length === 0) throw new OutboundAgentsError("Company not found.");
    const rows = await db
      .select({ id: leads.id })
      .from(leads)
      .innerJoin(contacts, eq(contacts.id, leads.contactId))
      .where(sql`${leadCompanyId} = ${input.companyId}`);
    return { leadIds: new Set(rows.map((r) => r.id)), names };
  }
  return null;
}

/**
 * Oldest of them first. Slack gives a thread from its start, so it is read to the end keeping the tail, at
 * most ten pages of 200.
 */
async function newestReplies(slack: SlackClient, channel: string, ts: string): Promise<SlackMessage[]> {
  let tail: SlackMessage[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page = await slack.replies({ channel, ts, cursor });
    tail = [...tail, ...page.messages.filter((m) => m.ts !== ts)].slice(-REPLIES_SHOWN);
    cursor = page.nextCursor;
  } while (cursor && ++pages < MAX_PAGES);
  return tail;
}

/** The notes `sendAgentFeedback` writes carry the post's ts, and a ts is one post. */
async function sentThroughFennec(db: DbOrTx, ts: string[]): Promise<Map<string, { userId: string; name: string }>> {
  if (ts.length === 0) return new Map();
  const rows = await db
    .select({ ts: sql<string>`${activities.payload}->>'slackTs'`, userId: users.id, name: users.name })
    .from(activities)
    .innerJoin(users, eq(users.id, activities.actorUserId))
    .where(
      and(
        eq(activities.kind, "note"),
        sql`${activities.payload}->>'channel' = 'slack'`,
        inArray(sql`${activities.payload}->>'slackTs'`, ts),
      ),
    );
  return new Map(rows.map((r) => [r.ts, { userId: r.userId, name: r.name }]));
}

function authorOf(m: SlackMessage, people: ReadonlyMap<string, SlackUser | null>): AgentPostAuthor {
  const isBot = Boolean(m.bot_id) || m.subtype === "bot_message";
  const botName = m.bot_profile?.name || m.username;
  if (isBot && botName) return { name: botName, isBot };
  if (!m.user) return { name: isBot ? "A bot" : "Someone", isBot };
  const found = people.get(m.user);
  return { name: found?.name ?? m.user, isBot: isBot || found?.isBot === true };
}

/**
 * By default the last 14 days on the business clock, at most 50 posts, newest first. Long text is cut
 * (POST_TEXT_MAX); `ts` reads one post whole.
 */
export async function agentPosts(
  db: DbOrTx,
  input: AgentPostsInput = {},
  deps: Deps = {},
): Promise<{ channel: string; since: string; until: string; posts: AgentPost[]; truncated: boolean }> {
  const { slack, channel, appOrigin } = connection(deps);
  const now = deps.now ?? new Date();
  const until = input.until ? instant("until", input.until, "end") : now;
  // Fourteen days back from wherever the window ends, so `until` alone moves it.
  const since = input.since ? instant("since", input.since, "start") : businessDaysAgo(DEFAULT_DAYS, until);
  if (since >= until) throw new OutboundAgentsError("since must be before until.");
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  const one = input.ts ?? null;
  if (one !== null && !/^\d+\.\d+$/.test(one)) {
    throw new OutboundAgentsError("ts must be a post's ts as this tool lists it, such as 1759800000.000100.");
  }
  const scope = one ? null : await postScope(db, input);
  const query = (!one && input.query?.trim().toLowerCase()) || null;
  const kinds = !one && input.kinds?.length ? new Set(input.kinds) : null;

  const messages: SlackMessage[] = [];
  let cursor: string | null = null;
  if (one) {
    // Slack's way to fetch one post: the window of its instant, both ends counted.
    const page = await slack.history({ channel, oldest: one, latest: one, inclusive: true, limit: 1 });
    messages.push(...page.messages.filter((m) => m.ts === one && POSTS.has(m.subtype)));
    if (messages.length === 0) {
      throw new OutboundAgentsError(`There is no post ${one} in the channel: ts names a post, not a reply in a thread.`);
    }
  } else {
    let pages = 0;
    do {
      const page = await slack.history({ channel, oldest: slackTs(since), latest: slackTs(until), cursor });
      messages.push(...page.messages.filter((m) => POSTS.has(m.subtype)));
      cursor = page.nextCursor;
    } while (cursor && ++pages < MAX_PAGES);
  }
  const formats = (await getSettings(db)).outboundAgentPostFormats;
  // Fennec's own posts, known by its notes; the head alone is only a claim.
  const fennecs = await sentThroughFennec(
    db,
    messages.filter((m) => saysFromFennec(m.text ?? "")).map((m) => m.ts),
  );

  // Each person once; a failed lookup leaves their id where the name would be.
  const people = new Map<string, SlackUser | null>();
  const lookUp = (ids: string[]) =>
    inBatches([...new Set(ids)].filter((id) => !people.has(id)), async (id) => {
      people.set(id, await slack.user(id).catch(() => null));
    });
  await lookUp(messages.flatMap((m) => (m.user ? [m.user] : [])));

  const matching = messages
    .map((m) => {
      const raw = m.text ?? "";
      const author = authorOf(m, people);
      const leadIds = leadIdsIn(raw, appOrigin);
      const viaFennec = fennecs.get(m.ts);
      const kind = classifyPost(raw, author.isBot, leadIds, viaFennec !== undefined, formats);
      return { m, raw, author, viaFennec, leadIds, kind, plain: plainText(raw) };
    })
    .filter((p) => !kinds || kinds.has(p.kind))
    .filter((p) => !scope || p.leadIds.some((id) => scope.leadIds.has(id)) || namesCompany(p.plain, scope.names))
    .filter((p) => !query || p.plain.toLowerCase().includes(query))
    .sort((a, b) => Number(b.m.ts) - Number(a.m.ts));
  const shown = matching.slice(0, limit);

  // A thread only under a post that links a lead.
  const extras = await inBatches(shown, async (p) => {
    const replyCount = p.m.reply_count ?? 0;
    const [permalink, thread] = await Promise.all([
      slack.permalink({ channel, ts: p.m.ts }).catch(() => null),
      p.leadIds.length > 0 && replyCount > 0
        ? newestReplies(slack, channel, p.m.ts).catch(() => [] as SlackMessage[])
        : Promise.resolve(null),
    ]);
    return { replyCount, permalink, thread };
  });
  const threads = extras.flatMap((e) => e.thread ?? []);
  await lookUp([
    ...[...shown.map((p) => p.raw), ...threads.map((r) => r.text ?? "")].flatMap(mentionedUsers),
    ...threads.flatMap((r) => (r.user ? [r.user] : [])),
  ]);
  const names = new Map([...people].flatMap(([id, user]) => (user ? [[id, user.name] as const] : [])));

  const built = shown.map((p, i): AgentPost => {
    const { replyCount, permalink, thread } = extras[i]!;
    const text = plainText(p.raw, names);
    return {
      ts: p.m.ts,
      at: isoOf(p.m.ts),
      kind: p.kind,
      author: p.author,
      ...(p.viaFennec ? { viaFennec: p.viaFennec } : {}),
      text: one ? text : clip(text, POST_TEXT_MAX),
      permalink,
      leadIds: p.leadIds,
      replyCount,
      ...(thread
        ? {
            replies: thread.map((r) => ({
              ts: r.ts,
              at: isoOf(r.ts),
              author: authorOf(r, people),
              text: clip(plainText(r.text ?? "", names), REPLY_TEXT_MAX),
            })),
          }
        : {}),
    };
  });
  // The newest posts up to the ceiling, always at least one.
  let fits = 0;
  for (let size = 0; fits < built.length; fits++) {
    size += JSON.stringify(built[fits]).length;
    if (fits > 0 && size > RESULT_MAX) break;
  }
  const posts = built.slice(0, fits);

  return {
    channel,
    since: one ? isoOf(one) : since.toISOString(),
    until: one ? isoOf(one) : until.toISOString(),
    posts,
    truncated: matching.length > posts.length || cursor !== null,
  };
}

type AgentRead = {
  from: "note" | "lead";
  /** The note's activity id; null for a lead's message. */
  noteId: string | null;
  leadId: string | null;
  contactId: string | null;
  at: string;
  agent: { id: string; name: string };
} & AgentNote;

interface AgentReadLead {
  id: string;
  name: string;
  company: string | null;
  status: string;
  /** The agent account that created it, or null when a person or a form did. */
  createdBy: { id: string; name: string } | null;
  testRecord: boolean;
}

/** The newest 50 reads and 100 leads; a company with more is read lead by lead. */
const MAX_READS = 50;
const MAX_LEADS = 100;

/**
 * Only rows an agent account wrote count; the same shapes typed by a person are a person's notes. Reads
 * the database alone, so it answers with Slack unconfigured.
 */
export async function agentReads(
  db: DbOrTx,
  input: { leadId?: string; contactId?: string; companyId?: string },
): Promise<{ leads: AgentReadLead[]; reads: AgentRead[] }> {
  const given = [input.leadId, input.contactId, input.companyId].filter(Boolean);
  if (given.length !== 1) throw new OutboundAgentsError("Send exactly one of leadId, contactId or companyId.");

  const leadWhere: SQL = input.leadId
    ? eq(leads.id, input.leadId)
    : input.contactId
      ? eq(leads.contactId, input.contactId)
      : sql`${leadCompanyId} = ${input.companyId}`;
  const leadRows = await db
    .select({
      id: leads.id,
      contactId: leads.contactId,
      status: leads.status,
      message: leads.message,
      createdAt: leads.createdAt,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      company: companies.name,
      testRecord: sql<boolean>`${isTestLead(leads.id)}`,
    })
    .from(leads)
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(companies, sql`${companies.id} = ${leadCompanyId}`)
    .where(leadWhere)
    .orderBy(desc(leads.createdAt))
    .limit(MAX_LEADS);

  if (input.leadId && leadRows.length === 0) throw new OutboundAgentsError(await leadNotFound(db));
  if (input.contactId && leadRows.length === 0) {
    const [contact] = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, input.contactId)).limit(1);
    if (!contact) throw new OutboundAgentsError("Contact not found.");
  }
  if (input.companyId && leadRows.length === 0) {
    const [company] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, input.companyId)).limit(1);
    if (!company) throw new OutboundAgentsError("Company not found.");
  }

  // Rows written in the transaction that created a lead share its created_at (Postgres' now() is the
  // transaction's start) and carry its id, so their actor is whoever made the lead.
  const leadIds = leadRows.map((l) => l.id);
  const creators = new Map<string, { id: string; name: string }>();
  if (leadIds.length > 0) {
    const rows = await db
      .selectDistinctOn([sql`${activities.payload}->>'leadId'`], {
        leadId: sql<string>`${activities.payload}->>'leadId'`,
        id: users.id,
        name: users.name,
      })
      .from(activities)
      .innerJoin(users, eq(users.id, activities.actorUserId))
      .innerJoin(leads, sql`${leads.id} = ${activities.payload}->>'leadId'`)
      .where(
        and(
          inArray(activities.contactId, [...new Set(leadRows.map((l) => l.contactId))]),
          inArray(sql`${activities.payload}->>'leadId'`, leadIds),
          eq(activities.kind, "system"),
          eq(activities.createdAt, leads.createdAt),
          eq(users.kind, "agent"),
        ),
      )
      .orderBy(sql`${activities.payload}->>'leadId'`, activities.id);
    for (const r of rows) creators.set(r.leadId, { id: r.id, name: r.name });
  }

  // For a company, also the notes on its opportunities and on the company itself.
  const contactIds = [...new Set(leadRows.map((l) => l.contactId))];
  if (input.contactId && !contactIds.includes(input.contactId)) contactIds.push(input.contactId);
  const about: SQL[] = [];
  if (contactIds.length > 0) about.push(inArray(activities.contactId, contactIds));
  if (input.companyId) {
    about.push(
      sql`${activities.contactId} IN (SELECT ${contacts.id} FROM ${contacts} WHERE ${contacts.companyId} = ${input.companyId})`,
      sql`${activities.dealId} IN (SELECT ${deals.id} FROM ${deals} WHERE ${deals.companyId} = ${input.companyId})`,
      and(eq(activities.subjectType, "company"), eq(activities.subjectId, input.companyId))!,
    );
  }
  const notes =
    about.length === 0
      ? []
      : await db
          .select({
            id: activities.id,
            body: activities.body,
            payload: activities.payload,
            occurredAt: activities.occurredAt,
            contactId: activities.contactId,
            agentId: users.id,
            agentName: users.name,
          })
          .from(activities)
          .innerJoin(users, eq(users.id, activities.actorUserId))
          .where(and(eq(activities.kind, "note"), eq(users.kind, "agent"), or(...about)))
          .orderBy(desc(activities.occurredAt))
          .limit(MAX_READS * 4);

  const reads: AgentRead[] = [];
  for (const n of notes) {
    // Synced mail is never a card on the timeline, so never a read here.
    const note = activitySourceKey(n.payload) ? null : parseAgentNote(n.body);
    if (!note) continue;
    const leadId = typeof n.payload?.leadId === "string" ? n.payload.leadId : null;
    reads.push({
      from: "note",
      noteId: n.id,
      leadId,
      contactId: n.contactId,
      at: n.occurredAt.toISOString(),
      agent: { id: n.agentId, name: n.agentName },
      ...note,
    });
  }
  // The Signal read an agent created a lead with is its message.
  for (const l of leadRows) {
    const agent = creators.get(l.id);
    const note = agent ? parseAgentNote(l.message) : null;
    if (agent && note) {
      reads.push({
        from: "lead",
        noteId: null,
        leadId: l.id,
        contactId: l.contactId,
        at: l.createdAt.toISOString(),
        agent,
        ...note,
      });
    }
  }
  reads.sort((a, b) => b.at.localeCompare(a.at));

  return {
    leads: leadRows.map((l) => ({
      id: l.id,
      name: `${l.firstName} ${l.lastName ?? ""}`.trim(),
      company: l.company,
      status: l.status,
      createdBy: creators.get(l.id) ?? null,
      testRecord: l.testRecord,
    })),
    reads: reads.slice(0, MAX_READS),
  };
}

const FEEDBACK_MAX = 4_000;
const FEEDBACK_TITLE = "Feedback to the agent";

/**
 * Claim, post, record. The note is written first as a claim (`pending`) under a short per-lead lock; Slack
 * is asked with no transaction open, so a slow Slack never holds a connection; a second transaction
 * records the post. The same person's same text on the lead within a minute finds the claim and answers
 * `alreadySent`. A refusal deletes the claim. A timeout, dropped connection or Slack 5xx may still have
 * posted, so the claim stays `unconfirmed` and a retry is told to check the channel. A process that dies
 * in between leaves the claim pending.
 */
export async function sendAgentFeedback(
  db: DbOrTx,
  input: { leadId: string; text: string; actorUserId: string },
  deps: Deps = {},
): Promise<{ ts: string | null; permalink: string | null; noteId: string; alreadySent?: true }> {
  const out = connection(deps);
  const text = input.text.trim();
  if (!text) throw new OutboundAgentsError("Write the feedback first.");
  if (text.length > FEEDBACK_MAX) {
    throw new OutboundAgentsError(`Keep the feedback under ${FEEDBACK_MAX.toLocaleString("en")} characters, or send it in parts.`);
  }

  const claim = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`agent-feedback:${input.leadId}`}))`);
    const [lead] = await tx
      .select({
        id: leads.id,
        contactId: leads.contactId,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        company: companies.name,
      })
      .from(leads)
      .innerJoin(contacts, eq(contacts.id, leads.contactId))
      .leftJoin(companies, sql`${companies.id} = ${leadCompanyId}`)
      .where(eq(leads.id, input.leadId))
      .limit(1);
    if (!lead) throw new OutboundAgentsError(await leadNotFound(tx));

    // Only the sender's own repeat: a colleague saying the same is their feedback.
    const [repeat] = await tx
      .select({ id: activities.id, payload: activities.payload })
      .from(activities)
      .where(
        and(
          eq(activities.contactId, lead.contactId),
          eq(activities.kind, "note"),
          eq(activities.actorUserId, input.actorUserId),
          eq(activities.body, text),
          sql`${activities.payload}->>'channel' = 'slack'`,
          sql`${activities.payload}->>'leadId' = ${lead.id}`,
          sql`${activities.createdAt} > now() - interval '1 minute'`,
        ),
      )
      .orderBy(desc(activities.createdAt))
      .limit(1);
    if (repeat) {
      const sent = repeat.payload as { slackTs?: string; permalink?: string | null; unconfirmed?: boolean };
      if (sent.unconfirmed) throw new OutboundAgentsError(POST_UNCONFIRMED);
      return { repeat: { ts: sent.slackTs ?? null, permalink: sent.permalink ?? null, noteId: repeat.id, alreadySent: true as const } };
    }

    const [actor] = await tx
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, input.actorUserId))
      .limit(1);
    const person = actor?.name || actor?.email || "a Fennec user";
    const label = lead.company || `${lead.firstName} ${lead.lastName ?? ""}`.trim() || lead.id;
    const link = `${out.appOrigin.replace(/\/+$/, "")}/leads/${lead.id}`;
    const message = `<${link}|${escapeMrkdwn(label)}> · feedback from ${escapeMrkdwn(person)} via Fennec\n\n${escapeMrkdwn(text)}`;
    const noteId = await recordActivity(tx, {
      kind: "note",
      subjectType: "contact",
      subjectId: lead.contactId,
      contactId: lead.contactId,
      actorUserId: input.actorUserId,
      title: FEEDBACK_TITLE,
      body: text,
      payload: { channel: "slack", leadId: lead.id, pending: true },
    });
    return { noteId, leadId: lead.id, message };
  });
  if (claim.repeat) return claim.repeat;
  const { noteId, leadId, message } = claim;
  const audit = (tx: DbOrTx, after: Record<string, unknown>) =>
    writeAudit(tx, {
      actorUserId: input.actorUserId,
      action: "lead.agent_feedback_sent",
      entityType: "lead",
      entityId: leadId,
      after: { noteId, text, ...after },
    });

  let ts: string;
  try {
    ({ ts } = await out.slack.postMessage({ channel: out.channel, text: message }));
  } catch (err) {
    const refused = err instanceof SlackError && !["timeout", "unreachable", "unconfirmed"].includes(err.code);
    await db.transaction(async (tx) => {
      if (refused) {
        await tx.delete(activities).where(eq(activities.id, noteId));
        return;
      }
      await tx
        .update(activities)
        .set({
          title: `${FEEDBACK_TITLE}, not confirmed by Slack`,
          payload: { channel: "slack", leadId, unconfirmed: true },
        })
        .where(eq(activities.id, noteId));
      await audit(tx, { slackTs: null, permalink: null, unconfirmed: true });
    });
    throw err;
  }
  // Posted is posted: a permalink Slack will not give now is not a reason to say it failed.
  const permalink = await out.slack.permalink({ channel: out.channel, ts }).catch(() => null);

  try {
    await db.transaction(async (tx) => {
      await tx
        .update(activities)
        .set({ payload: { channel: "slack", slackTs: ts, permalink, leadId } })
        .where(eq(activities.id, noteId));
      await audit(tx, { slackTs: ts, permalink });
    });
  } catch (err) {
    // The post is in the channel: "try again" would send it twice once the minute's check has passed.
    console.error(`[outbound-agents] feedback ${noteId} posted as ${ts} but not recorded:`, err);
    throw new OutboundAgentsError(
      "Posted in Slack, but Fennec could not note it on the timeline: check the channel before sending it again.",
    );
  }
  return { ts, permalink, noteId };
}
