import { sql } from "drizzle-orm";
import { autoActive, policyRow } from "@/lib/ai/policy";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import type { SlackMessage } from "./block-kit";
import type { AppKind, AppRef } from "./plan";
import { latenessWords } from "./reply";
import { slackSummaryFor } from "./summary";
import {
  renderCard,
  renderHandoff,
  renderMirror,
  renderRelayNotice,
  renderReopened,
  renderResolved,
  renderTranscript,
  TRANSCRIPT_LINES,
  type CardHolder,
  type CardSummaryState,
  type MirrorLayout,
  type SlackContent,
  type SlackMention,
  type TranscriptLine,
} from "./render";

// Loads what a thread delivery says from the rows as they stand when it is sent, under the inbox's content level at
// that moment (spec §5.3). At metadata the visitor's name and words are never selected, so no later change to a
// layout can leak them; the planner never queues a mirror at metadata, and one queued at full before an inbox
// switched is cancelled rather than sent.

export type ThreadRow = { channel_id: string; thread_ts: string | null; opened_reason: string; opened_message_id: string | null; connection_id: string };
export type InboxApp = { inbox_name: string; content: SlackContent; mention: SlackMention["kind"]; mention_group_id: string | null; mention_user_id: string | null };

type Conversation = {
  status: "open" | "waiting" | "resolved";
  handled_by: "agent" | "people";
  assignee_name: string | null;
  waiting_since: Date | string | null;
  contact_name: string | null;
};

const MIRRORS = new Set<AppKind>(["transcript", "message", "note"]);

export function isMirror(kind: AppKind): boolean {
  return MIRRORS.has(kind);
}

// `withName` is `content !== 'metadata'`, not `content === 'full'`: at the summary level the card names who is
// waiting. At metadata the name is not even selected, so no layout can leak it.
async function conversation(db: Database, conversationId: string, withName: boolean): Promise<Conversation> {
  const rows = await db.execute(sql`
    select c.status, c.handled_by, u.name as assignee_name, c.waiting_since, ${withName ? sql`ct.name` : sql`null`} as contact_name
    from conversations c join contacts ct on ct.id = c.contact_id left join users u on u.id = c.assignee_id
    where c.id = ${conversationId}`);
  const row = rows[0] as Conversation | undefined;
  if (!row) throw new Error("conversation_gone");
  return row;
}

async function actorName(db: Database, auditId: string | undefined): Promise<{ name: string | null; at: Date }> {
  if (!auditId) return { name: null, at: new Date() };
  const rows = await db.execute(sql`select u.name, a.created_at from audit_events a left join users u on u.id = a.actor_user_id where a.id = ${auditId}::uuid`);
  return { name: (rows[0]?.name as string | null | undefined) ?? null, at: rows[0] ? new Date(rows[0].created_at as string) : new Date() };
}

/** The card (§6.1), for a first post (`initial`, with the mention when people are needed) or an update. */
export async function cardMessage(db: Database, input: { deliveryId: string; conversationId: string; inboxId: string; inbox: InboxApp; thread: ThreadRow; initial: boolean; mention: boolean }): Promise<SlackMessage> {
  const full = input.inbox.content === "full";
  const c = await conversation(db, input.conversationId, input.inbox.content !== "metadata");
  let holder: CardHolder;
  if (c.status === "resolved") {
    const resolved = await db.execute(sql`
      select u.name from audit_events a left join users u on u.id = a.actor_user_id
      where a.conversation_id = ${input.conversationId} and a.action = 'conversation_updated' and a.details ->> 'toStatus' = 'resolved'
      order by a.created_at desc, a.id desc limit 1`);
    holder = { kind: "resolved", by: (resolved[0]?.name as string | null | undefined) ?? null };
  } else if (c.handled_by === "agent") {
    // Returned to the agent: it answers, whoever the conversation is still assigned to.
    holder = { kind: "agent" };
  } else if (c.assignee_name) {
    holder = { kind: "assigned", name: c.assignee_name };
  } else {
    holder = { kind: "waiting", since: c.waiting_since ? new Date(c.waiting_since) : null };
  }
  // The reason belongs to the current wait: once the agent holds it again, or someone has it, it is history.
  const reason = holder.kind === "waiting"
    ? ((await db.execute(sql`select details ->> 'reason' as reason from audit_events where conversation_id = ${input.conversationId} and action = 'agent_handoff' order by created_at desc, id desc limit 1`))[0]?.reason as string | null | undefined) ?? null
    : null;
  let quote: string | null = null;
  let summary: CardSummaryState | null = null;
  if (full) {
    const quoted = input.thread.opened_message_id
      ? await db.execute(sql`select body from messages where id = ${input.thread.opened_message_id}::uuid and conversation_id = ${input.conversationId}`)
      : await db.execute(sql`select body from messages where conversation_id = ${input.conversationId} and kind = 'incoming' order by created_at desc, id desc limit 1`);
    quote = (quoted[0]?.body as string | undefined) ?? null;
  } else if (input.inbox.content === "summary") {
    // The agent's words, not the visitor's: the one thing this level shows that metadata does not. A summary that
    // is not ready yet, or whose run failed, leaves the card as the metadata shape and says so (or says nothing).
    const found = await slackSummaryFor(db, input.conversationId);
    summary = found.state === "ready" ? { state: "ready", at: found.at, newer: found.newer } : found;
    quote = found.state === "ready" ? found.body : null;
  }
  let activity: { messages: number; lastVisitorAt: Date | null } | null = null;
  if (!full) {
    const counted = await db.execute(sql`
      select count(*)::int as n, max(created_at) filter (where kind = 'incoming') as last_visitor_at
      from messages where conversation_id = ${input.conversationId}`);
    const last = counted[0]?.last_visitor_at as string | Date | null | undefined;
    activity = { messages: Number(counted[0]?.n ?? 0), lastVisitorAt: last ? new Date(last) : null };
  }
  // The headline says why the thread exists, so the first post's notification is right however late it is sent; the
  // status line under it says who has the conversation now.
  const needsPeople = input.thread.opened_reason !== "every_conversation";
  // Return to agent is only drawn where it can work: the inbox in auto mode with its gate active. Read per card
  // rather than cached, because a suspended gate is exactly the moment a card must stop offering it.
  const { active: autoAvailable } = await autoActive(db, input.inboxId);
  return renderCard({
    deliveryId: input.deliveryId,
    content: input.inbox.content,
    mention: input.initial && input.mention ? { kind: input.inbox.mention, groupId: input.inbox.mention_group_id, userId: input.inbox.mention_user_id } : null,
    inboxName: input.inbox.inbox_name,
    visitorName: c.contact_name,
    quote,
    needsPeople,
    holder,
    reason,
    activity,
    summary,
    agentHolds: c.handled_by === "agent",
    canReturnToAgent: autoAvailable,
    conversationId: input.conversationId,
    baseUrl: config().BASE_URL,
  });
}

/** Everything but the card. Throws when a row the delivery names is gone; the outbox records that as dead. */
export async function threadMessage(db: Database, input: { deliveryId: string; conversationId: string; inboxId: string; kind: Exclude<AppKind, "card" | "thread_open">; ref: AppRef; inbox: InboxApp }): Promise<SlackMessage> {
  const { deliveryId, conversationId, ref, inbox } = input;
  const baseUrl = config().BASE_URL;
  const full = inbox.content === "full";
  const withName = inbox.content !== "metadata";
  const mention: SlackMention = { kind: inbox.mention, groupId: inbox.mention_group_id, userId: inbox.mention_user_id };
  if (input.kind === "transcript") {
    const through = ref.throughMessageId
      ? await db.execute(sql`select created_at, id from messages where id = ${ref.throughMessageId}::uuid and conversation_id = ${conversationId}`)
      : [];
    const bound = through[0] ? sql`and (created_at, id) <= (${through[0].created_at as string}::timestamptz, ${String(through[0].id)}::uuid)` : sql.empty();
    const rows = await db.execute(sql`
      select kind, body, author_name, agent_authored, created_at from messages
      where conversation_id = ${conversationId} ${bound}
      order by created_at desc, id desc limit ${TRANSCRIPT_LINES}`);
    const total = await db.execute(sql`select count(*)::int as n from messages where conversation_id = ${conversationId} ${bound}`);
    const lines: TranscriptLine[] = [...rows].reverse().map((row) => ({
      role: row.kind === "incoming" ? "visitor" : row.kind === "note" ? "note" : row.agent_authored ? "agent" : "staff",
      authorName: String(row.author_name),
      body: String(row.body),
      at: new Date(row.created_at as string),
    }));
    return renderTranscript({ deliveryId, lines, earlier: Math.max(0, Number(total[0]?.n ?? 0) - lines.length), conversationId, baseUrl });
  }
  if (input.kind === "message" || input.kind === "note") {
    const rows = await db.execute(sql`
      select m.kind, m.body, m.author_name, m.agent_authored, m.created_at, r.citations,
        (select count(*)::int from message_attachments a where a.message_id = m.id) as attachments
      from messages m left join ai_runs r on r.id = m.ai_run_id
      where m.id = ${ref.messageId ?? null}::uuid and m.conversation_id = ${conversationId}`);
    const m = rows[0];
    if (!m) throw new Error("message_gone");
    const at = new Date(m.created_at as string);
    let layout: MirrorLayout;
    if (ref.stillWaiting) {
      const c = await conversation(db, conversationId, withName);
      layout = { role: "still_waiting", agentName: String(m.author_name), visitorName: c.contact_name, reason: ref.reason ?? null, at };
    } else if (m.kind === "incoming") {
      layout = { role: "visitor", authorName: String(m.author_name), body: String(m.body), at, attachments: Number(m.attachments ?? 0) };
    } else if (m.kind === "note") {
      layout = { role: "note", authorName: String(m.author_name), body: String(m.body), at };
    } else if (m.agent_authored) {
      const citations = (Array.isArray(m.citations) ? m.citations : []) as { title?: unknown; versionNumber?: unknown }[];
      const cited = new Map<string, { title: string; versionNumber: number }>();
      for (const c of citations) {
        if (typeof c.title === "string" && typeof c.versionNumber === "number") cited.set(`${c.title}\u0000${c.versionNumber}`, { title: c.title, versionNumber: c.versionNumber });
      }
      layout = { role: "agent", authorName: String(m.author_name), body: String(m.body), at, citations: [...cited.values()].slice(0, 5) };
    } else {
      layout = { role: "staff", authorName: String(m.author_name), body: String(m.body), at };
    }
    return renderMirror({ ...layout, deliveryId, conversationId, baseUrl });
  }
  if (input.kind === "refusal") {
    const notice = ref.notice;
    if (!notice) throw new Error("notice_missing");
    // Read now, not when the notice was queued: by the time it posts, somebody else may hold the conversation, and
    // the line a person acts on should be true when they read it (spec §5.2).
    const held = await db.execute(sql`
      select u.name from conversations c left join users u on u.id = c.assignee_id where c.id = ${conversationId}`);
    return renderRelayNotice({
      deliveryId,
      code: notice.code,
      slackUserId: notice.slackUserId,
      inboxName: inbox.inbox_name,
      assigneeName: (held[0]?.name as string | null | undefined) ?? null,
      lateness: notice.ts ? latenessWords(notice.ts) : null,
      conversationId,
      baseUrl,
    });
  }
  const c = await conversation(db, conversationId, withName);
  if (input.kind === "handoff") {
    const policy = await policyRow(db, input.inboxId);
    return renderHandoff({
      deliveryId, content: inbox.content, mention: ref.mention ? mention : { kind: "none", groupId: null, userId: null }, visitorName: c.contact_name, reason: ref.reason ?? null,
      toldLine: full ? policy.handoff_message : null, keepsAnswering: policy.mode === "auto" && policy.answer_after_handoff,
    });
  }
  if (input.kind === "resolved") {
    const actor = await actorName(db, ref.auditId);
    return renderResolved({ deliveryId, content: inbox.content, visitorName: c.contact_name, by: actor.name, at: actor.at });
  }
  return renderReopened({ deliveryId, content: inbox.content, mention: ref.mention ? mention : null, visitorName: c.contact_name });
}
