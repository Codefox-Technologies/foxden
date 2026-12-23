import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import { takeOver } from "@/lib/ai/agent";
import { lockAiConversation, requireSendableAiRun } from "@/lib/ai/service";
import type { HandledBy } from "@/lib/ai/types";
import type { Database } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { recordSlack } from "@/lib/slack/record";
import { recordWhatsApp, requireWhatsAppCanSend } from "@/lib/whatsapp/record";
import { emailRecipient, queueEmailReply } from "@/lib/mailbox/reply";
import { canAccessInbox, notFound, requireLiveActor, validateBody } from "./access";
import { notify, notifyMentions } from "./notifications";
import { storeAttachment, type AttachmentUpload } from "./attachments";
import { listInboxChannels } from "./inboxes";
import { CONVERSATION_CHANNELS, type ConversationChannel, type ConversationSort, decodeListCursor, encodeListCursor, type UpdatedWithin, updatedWithinInterval, type WaitingOver, waitingOverInterval } from "./conversation-list";
import { decodeCursor, projectMessagePage } from "./projection";
import type {
  ConversationDetail,
  ConversationSlackView,
  ConversationStatus,
  ConversationSummary,
  MessageProjectionRow,
  StaffWorkspace,
} from "./types";
import { organisationName } from "@/lib/org";
import { announceConversationResolved } from "@/lib/suite-events/conversations";
import { connectors } from "@/lib/connectors";
import { capeCallUrl } from "@/lib/cape";

type SummaryRow = {
  id: string;
  inbox_id: string;
  contact_name: string;
  contact_email: string | null;
  subject: string;
  preview: string;
  status: ConversationStatus;
  assignee_id: string | null;
  assignee_name: string | null;
  version: number;
  updated_at: Date;
  created_at: Date;
  waiting_since: Date | null;
  handled_by: HandledBy;
  needs_me: boolean;
  channel: ConversationChannel;
  in_slack: boolean;
  // Not selected by the locked read, which is never made a summary.
  tags: string[];
};

/*
 * The medium hangs off the contact's identity in that inbox. A lateral taking one row, because a join would duplicate
 * the conversation if a contact held two identities. `coalesce` covers a row seeded without one, which is a web chat.
 */
export const CHANNEL = sql`left join lateral (
  select ci.channel from channel_identities ci
  where ci.inbox_id = c.inbox_id and ci.contact_id = c.contact_id
  order by ci.created_at, ci.id limit 1
) ci on true`;
// Whether a Slack thread in a still-connected workspace mirrors it. A join after FROM rather than a subquery in the
// select list, so the locked read in `accessibleSummary` keeps its `from conversations c` inside what
// pg_stat_activity shows (the lock tests find the blocked write by it).
const SLACK_THREAD = sql`left join lateral (
  select true as mirrored from slack_threads t
  join slack_connections k on k.id = t.connection_id and k.state <> 'disconnected'
  where t.conversation_id = c.id
) st on true`;
// Its tags, alphabetical. A lateral after FROM for the same pg_stat_activity reason as SLACK_THREAD.
// The locked read in `accessibleSummary` leaves both out: it never becomes a summary, and its text before FROM is
// already at the edge of what pg_stat_activity keeps.
const TAGS = sql`left join lateral (
  select coalesce(json_agg(ct_tag.tag order by ct_tag.tag), '[]'::json) as tags from conversation_tags ct_tag where ct_tag.conversation_id = c.id
) tg on true`;
const TAGS_COLUMN = sql`, tg.tags`;
const CHANNEL_COLUMN = sql`coalesce(ci.channel, 'web') as channel, coalesce(st.mirrored, false) as in_slack`;

function needsMe(actorId: string) {
  return sql`(c.status <> 'resolved' and (
    c.assignee_id is not distinct from ${actorId}::uuid
    or exists (
      select 1 from ai_runs r
      where r.conversation_id = c.id and r.actor_user_id = ${actorId}::uuid and r.kind = 'reply'
        and r.state = 'ready' and r.conversation_version = c.version
    )
    or (c.handled_by = 'people' and c.assignee_id is null and exists (
      select 1 from audit_events h
      where h.conversation_id = c.id and h.action = 'agent_handoff'
        and not exists (
          select 1 from audit_events t
          where t.conversation_id = c.id and t.action = 'taken_over' and t.created_at > h.created_at
        )
    ))
  ))`;
}

function summary(row: SummaryRow): ConversationSummary {
  return {
    id: row.id,
    inboxId: row.inbox_id,
    contactName: row.contact_name,
    contactEmail: row.contact_email,
    subject: row.subject,
    preview: row.preview,
    status: row.status,
    assigneeId: row.assignee_id,
    assigneeName: row.assignee_name,
    version: row.version,
    updatedAt: new Date(row.updated_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
    waitingSince: row.waiting_since ? new Date(row.waiting_since).toISOString() : null,
    handledBy: row.handled_by,
    needsMe: row.needs_me,
    channel: row.channel,
    inSlack: row.in_slack,
    tags: row.tags,
  };
}

async function accessibleSummary(db: Database, actor: StaffUser, id: string, lock = false): Promise<{ actor: StaffUser; row: SummaryRow }> {
  let liveActor = lock ? null : await requireLiveActor(db, actor);
  const rows = await db.execute(sql`
    select c.id, c.inbox_id, ct.name as contact_name, ct.email as contact_email,
      c.subject, c.preview, c.status, c.assignee_id, assignee.name as assignee_name,
      c.version, c.updated_at, c.created_at, c.waiting_since, c.handled_by, ${needsMe(actor.id)} as needs_me,
      ${CHANNEL_COLUMN}${lock ? sql.empty() : TAGS_COLUMN}
    from conversations c
    join contacts ct on ct.id = c.contact_id
    left join users assignee on assignee.id = c.assignee_id
    ${CHANNEL}
    ${SLACK_THREAD}
    ${lock ? sql.empty() : TAGS}
    where c.id = ${id}
    limit 1
    ${lock ? sql`for update of c` : sql.empty()}
  `);
  const row = rows[0] as SummaryRow | undefined;
  if (lock) liveActor = await requireLiveActor(db, actor);
  if (!liveActor) throw notFound();
  if (!row || !(await canAccessInbox(db, liveActor, row.inbox_id))) throw notFound();
  return { actor: liveActor, row };
}

async function detail(db: Database, actor: StaffUser, id: string, before?: string): Promise<ConversationDetail> {
  const { row } = await accessibleSummary(db, actor, id);
  const cursor = before ? decodeCursor(before) : null;
  const rows = await db.execute(sql`
    select id, kind, body, author_name, agent_authored, ai_run_id, source, created_at, created_at::text as created_at_cursor,
      coalesce((
        select json_agg(json_build_object('id', a.id, 'contentType', a.content_type, 'filename', a.filename) order by a.created_at)
        from message_attachments a where a.message_id = messages.id
      ), '[]'::json) as attachments
    from messages
    where conversation_id = ${id}
      ${cursor ? sql`and (created_at, id) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)` : sql.empty()}
    order by created_at desc, id desc
    limit 101
  `);
  const projected = projectMessagePage(rows.map((message) => {
    const value = message as { id: string; kind: MessageProjectionRow["kind"]; body: string; author_name: string; agent_authored: boolean; ai_run_id: string | null; source: MessageProjectionRow["source"]; created_at: Date; created_at_cursor: string; attachments: MessageProjectionRow["attachments"] };
    return { id: value.id, kind: value.kind, body: value.body, authorName: value.author_name, agentAuthored: value.agent_authored, aiRunId: value.ai_run_id, source: value.source, createdAt: new Date(value.created_at).toISOString(), cursorCreatedAt: value.created_at_cursor, attachments: value.attachments };
  }), "staff", 100);
  const handoffs = await db.execute(sql`
    select details ->> 'reason' as reason, created_at from audit_events
    where conversation_id = ${id} and action = 'agent_handoff' order by created_at desc, id desc limit 20`);
  return { ...summary(row), ...projected, handoffs: handoffs.map((event) => ({ reason: String(event.reason ?? ""), createdAt: new Date(event.created_at as string).toISOString() })), slack: await slackLine(db, id), callUrl: await capeCallUrl(db, row), replyReachesNobody: await replyReachesNobody(db, id, row.contact_email) };
}

async function replyReachesNobody(db: Database, id: string, email: string | null): Promise<boolean> {
  if (email) return false;
  return (await db.execute(sql`select 1 from growth_handovers where conversation_id = ${id} limit 1`)).length > 0;
}

// The inbox's Slack line: which channel holds this conversation's thread, and what has not reached it.
async function slackLine(db: Database, id: string): Promise<ConversationSlackView | null> {
  const rows = await db.execute(sql`
    select t.channel_id, s.channel_id as inbox_channel_id, s.channel_label, s.channel_url,
      (select count(*)::int from slack_deliveries d where d.conversation_id = t.conversation_id and d.target = 'app' and d.state in ('pending', 'sending', 'failed', 'held')) as waiting,
      (select count(*)::int from slack_deliveries d where d.conversation_id = t.conversation_id and d.target = 'app' and d.state = 'held') as held
    from slack_threads t
    join slack_connections k on k.id = t.connection_id and k.state <> 'disconnected'
    join conversations c on c.id = t.conversation_id
    left join slack_inbox_settings s on s.inbox_id = c.inbox_id
    where t.conversation_id = ${id}`);
  const row = rows[0] as { channel_id: string; inbox_channel_id: string | null; channel_label: string | null; channel_url: string | null; waiting: number; held: number } | undefined;
  if (!row) return null;
  // A thread stays in the channel it opened in; the inbox's label and link describe that channel only while it is still the inbox's.
  const same = row.channel_id === row.inbox_channel_id;
  const waiting = Number(row.waiting);
  return {
    channelLabel: same ? row.channel_label : null,
    channelUrl: same ? row.channel_url : null,
    state: Number(row.held) > 0 ? "held" : waiting > 0 ? "waiting" : "up_to_date",
    waiting,
  };
}

export async function getWorkspace(db: Database, actor: StaffUser): Promise<StaffWorkspace> {
  const liveActor = await requireLiveActor(db, actor);
  const colleagueRows = await db.execute(sql`select id, name from users where status = 'active' order by name, id`);
  return {
    user: liveActor,
    organisationName: organisationName(),
    // One definition of which inboxes an operator may see, shared with the MCP tool, so a visibility rule cannot
    // be changed in one door and not the other.
    inboxes: await listInboxChannels(db, liveActor),
    colleagues: colleagueRows.map((row) => ({ id: String(row.id), name: String(row.name) })),
    connectors: [...connectors()],
  };
}

// Which conversations a live actor's lists reach: every inbox for an admin, the granted ones for a member.
export const visibleInbox = (actor: StaffUser) => sql`(${actor.role === "admin"} or exists (
  select 1 from inbox_grants g where g.inbox_id = c.inbox_id and g.user_id = ${actor.id}
))`;

const SORTS: Record<ConversationSort, { key: ReturnType<typeof sql>; direction: "asc" | "desc" }> = {
  updated: { key: sql`c.updated_at`, direction: "desc" },
  created: { key: sql`c.created_at`, direction: "desc" },
  waiting: { key: sql`coalesce(case when c.status <> 'resolved' then c.waiting_since end, 'infinity'::timestamptz)`, direction: "asc" },
};

export async function listConversations(
  db: Database,
  actor: StaffUser,
  filter: {
    inboxId?: string;
    /** "unresolved" is open or waiting: what the People page counts as open. */
    status?: ConversationStatus | "unresolved";
    /** "me", "unassigned", or a teammate's id. */
    assigned?: string;
    handledBy?: HandledBy;
    /** The medium it arrived by, not the inbox — see CONVERSATION_CHANNELS. */
    channel?: ConversationChannel;
    search?: string;
    updatedWithin?: UpdatedWithin;
    waitingOver?: WaitingOver;
    needs?: "me";
    /** Only conversations carrying this tag (normalised, so "Billing" finds "billing"). */
    tag?: string;
    sort?: ConversationSort;
    cursor?: string;
  },
): Promise<{ items: ConversationSummary[]; nextCursor: string | null }> {
  const liveActor = await requireLiveActor(db, actor);
  if (filter.status && !(["open", "waiting", "resolved", "unresolved"] as const).includes(filter.status)) {
    throw new AppError("invalid_filter", 400, "Conversation status is invalid.");
  }
  const sortName = filter.sort ?? "updated";
  const sort = SORTS[sortName];
  if (!sort || (filter.updatedWithin && !(["24h", "3d", "7d"] as const).includes(filter.updatedWithin))
    || (filter.channel && !CONVERSATION_CHANNELS.includes(filter.channel))
    || (filter.waitingOver && !(["1h", "4h", "24h"] as const).includes(filter.waitingOver))) {
    throw new AppError("invalid_filter", 400, "Conversation filter is invalid.");
  }
  const search = filter.search?.trim().slice(0, 200) || null;
  // The words as typed: `%` and `_` are LIKE's wildcards, and a search for "50%" must not match every row.
  const like = search ? `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const tag = filter.tag === undefined ? null : normaliseTag(filter.tag);
  const cursor = filter.cursor ? decodeListCursor(filter.cursor, sortName) : null;
  const flag = needsMe(liveActor.id);
  const after = sort.direction === "asc" ? sql`>` : sql`<`;
  const direction = sort.direction === "asc" ? sql`asc` : sql`desc`;
  const rows = await db.execute(sql`
    select c.id, c.inbox_id, ct.name as contact_name, ct.email as contact_email,
      c.subject, c.preview, c.status, c.assignee_id, assignee.name as assignee_name,
      c.version, c.updated_at, c.created_at, c.waiting_since, c.handled_by,
      ${flag} as needs_me, ${CHANNEL_COLUMN}${TAGS_COLUMN}, (${sort.key})::text as sort_key
    from conversations c
    join contacts ct on ct.id = c.contact_id
    left join users assignee on assignee.id = c.assignee_id
    ${CHANNEL}
    ${SLACK_THREAD}
    ${TAGS}
    where ${visibleInbox(liveActor)}
      ${filter.inboxId ? sql`and c.inbox_id = ${filter.inboxId}::uuid` : sql.empty()}
      ${filter.status === "unresolved" ? sql`and c.status <> 'resolved'` : filter.status ? sql`and c.status = ${filter.status}` : sql.empty()}
      ${filter.assigned === "me" ? sql`and c.assignee_id = ${liveActor.id}`
        : filter.assigned === "unassigned" ? sql`and c.assignee_id is null`
        : filter.assigned ? sql`and c.assignee_id = ${filter.assigned}::uuid` : sql.empty()}
      ${filter.handledBy ? sql`and c.handled_by = ${filter.handledBy}` : sql.empty()}
      ${filter.channel ? sql`and coalesce(ci.channel, 'web') = ${filter.channel}` : sql.empty()}
      ${filter.updatedWithin ? sql`and c.updated_at >= now() - ${updatedWithinInterval(filter.updatedWithin)}::interval` : sql.empty()}
      ${filter.waitingOver ? sql`and c.status <> 'resolved' and c.waiting_since <= now() - ${waitingOverInterval(filter.waitingOver)}::interval` : sql.empty()}
      ${filter.needs === "me" ? sql`and ${flag}` : sql.empty()}
      ${tag ? sql`and exists (select 1 from conversation_tags tf where tf.conversation_id = c.id and tf.tag = ${tag})` : sql.empty()}
      ${like ? sql`and (ct.name ilike ${like} or coalesce(ct.email, '') ilike ${like} or c.subject ilike ${like} or c.preview ilike ${like}
        or exists (select 1 from messages m where m.conversation_id = c.id and m.body ilike ${like})
      )` : sql.empty()}
      ${cursor ? sql`and (${sort.key}, c.id) ${after} (${cursor.key}::timestamptz, ${cursor.id}::uuid)` : sql.empty()}
    order by ${sort.key} ${direction}, c.id ${direction}
    limit 51
  `);
  const page = (rows as unknown as (SummaryRow & { sort_key: string })[]).slice(0, 50);
  const last = page[page.length - 1];
  return {
    items: page.map(summary),
    nextCursor: rows.length > 50 && last ? encodeListCursor({ sort: sortName, key: last.sort_key, id: last.id }) : null,
  };
}

export async function getConversation(db: Database, actor: StaffUser, id: string, before?: string): Promise<ConversationDetail> {
  return detail(db, actor, id, before);
}

export async function getStaffAttachment(db: Database, actor: StaffUser, attachmentId: string): Promise<{ storageKey: string; contentType: string; filename: string | null }> {
  const liveActor = await requireLiveActor(db, actor);
  const rows = await db.execute(sql`
    select a.storage_key, a.content_type, a.filename, c.inbox_id from message_attachments a
    join messages m on m.id = a.message_id
    join conversations c on c.id = m.conversation_id
    where a.id = ${attachmentId}
    limit 1
  `);
  const row = rows[0] as { storage_key: string; content_type: string; filename: string | null; inbox_id: string } | undefined;
  if (!row || !(await canAccessInbox(db, liveActor, row.inbox_id))) throw notFound();
  return { storageKey: row.storage_key, contentType: row.content_type, filename: row.filename };
}

export async function sendStaffMessage(
  db: Database,
  actor: StaffUser,
  id: string,
  input: {
    body: string;
    kind: "outgoing" | "note";
    requestId: string;
    expectedVersion: number;
    aiRunId?: string;
    /** A `"slack"` message's text is never shown to a model. */
    source?: "culpeo" | "slack";
    /** Images, stored as a visitor's are. A WhatsApp reply still carries its text only (`recordWhatsApp`). */
    attachments?: AttachmentUpload[];
  },
): Promise<ConversationDetail> {
  const body = validateBody(input.body);
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    if (input.aiRunId) await lockAiConversation(tx, id);
    const { actor: liveActor, row } = await accessibleSummary(tx, actor, id, true);
    const existingRows = await tx.execute(sql`
      select body, kind, ai_run_id, source from messages
      where conversation_id = ${id} and author_user_id = ${liveActor.id} and request_id = ${input.requestId}::uuid
      limit 1
    `);
    const existing = existingRows[0] as { body: string; kind: string; ai_run_id: string | null; source: string } | undefined;
    if (existing) {
      // `source` joins the idempotency comparison: the same request id must not be reusable to relabel where a
      // message came from, which is what §9.4's model exclusion reads.
      if (existing.body !== body || existing.kind !== input.kind || existing.ai_run_id !== (input.aiRunId ?? null) || existing.source !== (input.source ?? "culpeo")) {
        throw new AppError("idempotency_conflict", 409, "This request ID was already used for a different message.");
      }
      return;
    }
    if (row.version !== input.expectedVersion) throw new AppError("conversation_changed", 409, "The conversation changed. Refresh and try again.");
    if (input.kind === "outgoing" && row.assignee_id && row.assignee_id !== liveActor.id) {
      throw new AppError("conversation_owned", 409, "Take over this conversation before replying.");
    }

    if (input.aiRunId && input.kind !== "outgoing") throw new AppError("ai_run_unusable", 409, "A reply draft cannot be used for a private note.");
    const aiRun = input.aiRunId ? await requireSendableAiRun(tx, liveActor, id, input.aiRunId) : null;

    // An email conversation's reply is an email: refused here, before anything is written, when it cannot be one.
    const emailTo = input.kind === "outgoing" ? await emailRecipient(tx, id, liveActor.id) : null;
    if (input.kind === "outgoing") await requireWhatsAppCanSend(tx, id);

    const messageId = randomUUID();
    await tx.execute(sql`
      insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id, ai_run_id, source)
      values (${messageId}, ${id}, ${input.kind}, ${body}, ${liveActor.name}, ${liveActor.id}, ${input.requestId}::uuid, ${input.aiRunId ?? null}::uuid, ${input.source ?? "culpeo"})
    `);
    // After the message row, as `sendVisitorMessage` does, so the foreign key always has its message. A note's
    // images stay as private as the note: the visitor's read skips notes (`getVisitorAttachment`).
    for (const upload of input.attachments ?? []) {
      const stored = await storeAttachment(upload);
      await tx.execute(sql`
        insert into message_attachments (id, message_id, storage_key, content_type, byte_size)
        values (${stored.id}, ${messageId}, ${stored.storageKey}, ${stored.contentType}, ${stored.byteSize})
      `);
    }
    await takeOver(tx, id, liveActor.id, input.kind === "note" ? "note" : "reply");
    if (input.kind === "outgoing") {
      // The first person to reply holds the conversation. An agent identity answers under its own name but never
      // holds one (the owner picker offers people only, `canHold`), so an agent's reply leaves it for a person.
      // A reply after an item made from this conversation was finished is how the customer hears of it.
      await tx.execute(sql`update conversation_work set told_at = now() where conversation_id = ${id} and done_at is not null and told_at is null`);
      await tx.execute(sql`
        update conversations set
          assignee_id = coalesce(assignee_id, (select u.id from users u where u.id = ${liveActor.id}::uuid and u.kind = 'person')),
          preview = ${body}, waiting_since = null, version = version + 1, updated_at = now()
        where id = ${id}
      `);
    } else {
      await tx.execute(sql`update conversations set version = version + 1, updated_at = now() where id = ${id}`);
    }
    await tx.execute(sql`
      insert into audit_events (id, conversation_id, actor_user_id, action, details)
      values (${randomUUID()}, ${id}, ${liveActor.id}, ${input.kind === "note" ? "note_added" : "message_sent"}, ${JSON.stringify({ messageId, ...(aiRun ? { aiRunId: aiRun.id, conversationVersion: aiRun.conversation_version, references: aiRun.citations.map(({ chunkId, versionId }) => ({ chunkId, versionId })) } : {}) })}::jsonb)
    `);
    if (aiRun) await tx.execute(sql`update ai_runs set state = 'sent' where id = ${aiRun.id}`);
    if (input.kind === "note") await notifyMentions(tx, id, body, liveActor);
    await recordSlack(tx, id, { change: "staff_message", messageId, note: input.kind === "note" });
    // A WhatsApp conversation's reply leaves on the same transaction (`lib/whatsapp/record.ts`); a note never does.
    await recordWhatsApp(tx, id, { messageId, kind: input.kind });
    if (emailTo) await queueEmailReply(tx, { conversationId: id, messageId, recipient: emailTo });
  });
  return detail(db, actor, id);
}

// Who may hold a conversation in an inbox: an active person who can see it (an admin sees every inbox, a member
// the ones granted); an agent identity never holds one. One rule for the PATCH's refusal, the owner picker's list
// and a reply's take-over, so the three cannot drift.
const canHold = (inboxId: string) => sql`u.kind = 'person' and u.status = 'active' and (u.role = 'admin' or exists (
  select 1 from inbox_grants g where g.inbox_id = ${inboxId}::uuid and g.user_id = u.id
))`;

/** People only, since an agent never holds a conversation from the inbox. No role and no status in the answer. */
export async function listAssignees(db: Database, actor: StaffUser, inboxId: string): Promise<{ id: string; name: string; email: string }[]> {
  const liveActor = await requireLiveActor(db, actor);
  if (!(await canAccessInbox(db, liveActor, inboxId))) throw notFound();
  const rows = await db.execute(sql`
    select u.id, u.name, u.email from users u where ${canHold(inboxId)} order by u.name, u.id
  `);
  return rows.map((row) => ({ id: String(row.id), name: String(row.name), email: String(row.email) }));
}

export async function updateConversation(
  db: Database,
  actor: StaffUser,
  id: string,
  input: { expectedVersion: number; status?: ConversationStatus; assigneeId?: string | null },
): Promise<ConversationDetail> {
  if (input.status === undefined && input.assigneeId === undefined) throw new AppError("invalid_update", 400, "No conversation change was supplied.");
  if (input.status && !(["open", "waiting", "resolved"] as const).includes(input.status)) throw new AppError("invalid_update", 400, "Conversation status is invalid.");
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const { actor: liveActor, row } = await accessibleSummary(tx, actor, id, true);
    if (row.version !== input.expectedVersion) throw new AppError("conversation_changed", 409, "The conversation changed. Refresh and try again.");
    if (input.assigneeId) {
      const candidates = await tx.execute(sql`
        select u.id from users u where u.id = ${input.assigneeId} and ${canHold(row.inbox_id)} limit 1
      `);
      if (candidates.length === 0) throw new AppError("invalid_assignee", 400, "The assignee cannot access this inbox.");
    }
    const status = input.status ?? row.status;
    const assigneeId = input.assigneeId === undefined ? row.assignee_id : input.assigneeId;
    await tx.execute(sql`
      update conversations set status = ${status}, assignee_id = ${assigneeId}::uuid,
        version = version + 1, updated_at = now()
      where id = ${id}
    `);
    await takeOver(tx, id, liveActor.id, "update");
    const auditId = randomUUID();
    await tx.execute(sql`
      insert into audit_events (id, conversation_id, actor_user_id, action, details)
      values (${auditId}, ${id}, ${liveActor.id}, 'conversation_updated',
        ${JSON.stringify({ fromStatus: row.status, toStatus: status, fromAssigneeId: row.assignee_id, toAssigneeId: assigneeId })}::jsonb)
    `);
    if (assigneeId && assigneeId !== row.assignee_id) {
      // `notify` never tells the actor, so assigning yourself writes nothing.
      await notify(tx, { kind: "conversation_assigned", conversationId: id, actorName: liveActor.name, actorUserId: liveActor.id, to: [assigneeId] });
    }
    const resolved = status === "resolved" && row.status !== "resolved";
    await recordSlack(tx, id, { change: "updated", auditId, resolved });
    // The suite hears it too (ids and facts, never a message); inert without Admin.
    if (resolved) await announceConversationResolved(tx, { conversationId: id, inboxId: row.inbox_id, channel: row.channel, openedAt: row.created_at, auditId });
  });
  return detail(db, actor, id);
}

// Tags (migration 0035): a short label staff put on a conversation. Stored normalised, so the same word typed two
// ways is one tag; at most ten on a conversation. Adding or removing one is audited but does not bump the version:
// a label changes nothing a reply or a ready draft was written against, and the inbox's poll shows it to everyone.
const TAG_MAX_LENGTH = 32;
export const TAGS_PER_CONVERSATION = 10;

function normaliseTag(value: string): string {
  const tag = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (tag.length < 1 || tag.length > TAG_MAX_LENGTH || /\p{Cc}/u.test(tag)) {
    throw new AppError("invalid_tag", 400, `A tag must be between 1 and ${TAG_MAX_LENGTH} characters.`);
  }
  return tag;
}

export async function addConversationTag(db: Database, actor: StaffUser, id: string, input: { tag: string }): Promise<ConversationDetail> {
  const tag = normaliseTag(input.tag);
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const { actor: liveActor } = await accessibleSummary(tx, actor, id, true);
    // Read again under the lock: the locked read's own tags are from before a concurrent add committed.
    const current = (await tx.execute(sql`select tag from conversation_tags where conversation_id = ${id}`)).map((row) => String(row.tag));
    if (current.includes(tag)) return;
    if (current.length >= TAGS_PER_CONVERSATION) {
      throw new AppError("too_many_tags", 409, `A conversation can carry ${TAGS_PER_CONVERSATION} tags. Remove one first.`);
    }
    await tx.execute(sql`insert into conversation_tags (conversation_id, tag, created_by) values (${id}, ${tag}, ${liveActor.id}) on conflict do nothing`);
    await tx.execute(sql`
      insert into audit_events (id, conversation_id, actor_user_id, action, details)
      values (${randomUUID()}, ${id}, ${liveActor.id}, 'tag_added', ${JSON.stringify({ tag })}::jsonb)
    `);
  });
  return detail(db, actor, id);
}

export async function removeConversationTag(db: Database, actor: StaffUser, id: string, input: { tag: string }): Promise<ConversationDetail> {
  const tag = normaliseTag(input.tag);
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const { actor: liveActor } = await accessibleSummary(tx, actor, id, true);
    const removed = await tx.execute(sql`delete from conversation_tags where conversation_id = ${id} and tag = ${tag} returning tag`);
    if (removed.length === 0) return;
    await tx.execute(sql`
      insert into audit_events (id, conversation_id, actor_user_id, action, details)
      values (${randomUUID()}, ${id}, ${liveActor.id}, 'tag_removed', ${JSON.stringify({ tag })}::jsonb)
    `);
  });
  return detail(db, actor, id);
}

/** The tags in use on conversations the actor can see, most used first: the inbox's suggestions and its Tag filter. */
export async function listTags(db: Database, actor: StaffUser, filter: { inboxId?: string }): Promise<{ tags: { tag: string; conversations: number }[] }> {
  const liveActor = await requireLiveActor(db, actor);
  const rows = await db.execute(sql`
    select t.tag, count(*)::int as conversations
    from conversation_tags t
    join conversations c on c.id = t.conversation_id
    where ${visibleInbox(liveActor)}
      ${filter.inboxId ? sql`and c.inbox_id = ${filter.inboxId}::uuid` : sql.empty()}
    group by t.tag
    order by count(*) desc, t.tag
    limit 200
  `);
  return { tags: rows.map((row) => ({ tag: String(row.tag), conversations: Number(row.conversations) })) };
}
