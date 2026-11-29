import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { aiAvailable } from "@/lib/ai/client";
import { policyRow } from "@/lib/ai/policy";
import type { StaffUser } from "@/lib/auth/types";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { canAccessInbox, notFound, requireLiveActor } from "@/lib/domain/access";
import { AppError } from "@/lib/errors";
import type { ThreadReplyMode } from "./reply";
import type { SlackBackend } from "./backend";
import { connectionToken, liveConnection } from "./connection";
import { holdChannel, holdConnection, releaseChannel, releaseWebhook } from "./outbox";
import { webhookChannelKey, type OpenThreadsFor } from "./plan";
import { renderChannelNotice, type SlackContent, type SlackMention } from "./render";
import { isSlackWebhookUrl, sealSlackSecret, WEBHOOK_URL_HINT } from "./secrets";

// Per-inbox Slack settings (spec §4, §5.8): one row per inbox, read with defaults when absent (revision 0) and
// written by an active administrator with the revision they last read. The webhook URL is write-only: the browser
// sends it, the server seals it, and every response carries `set: true` and a fixed hint, never the URL.

export type SlackInboxDelivery = "off" | "webhook" | "app";
export type WebhookState = "unchecked" | "ok" | "rejected" | "unreadable";
export type ChannelState = "unchecked" | "ok" | "missing";
export type DeliveryState = "pending" | "sending" | "sent" | "failed" | "held" | "dead" | "cancelled";

export type SlackInboxSettingsView = {
  inboxId: string;
  revision: number;
  delivery: SlackInboxDelivery;
  webhookUrl: { set: boolean; hint: string | null };
  webhookState: WebhookState;
  content: SlackContent;
  mention: SlackMention["kind"];
  mentionGroupId: string | null;
  mentionGroupLabel: string | null;
  mentionUserId: string | null;
  mentionUserLabel: string | null;
  /**
   * When the chosen user group stopped resolving in the workspace, and notices started going to `@here` instead
   * (migration 0027); null while the mention is going where it was configured to. The worker clears it the moment
   * the group resolves again, and saving the mention clears it too.
   */
  mentionFellBackAt: string | null;
  /** The app target: where new threads open, whether Check has proved Culpeo can post there, and when to open one. */
  channel: { id: string; url: string | null; label: string | null; state: ChannelState } | null;
  openThreadsFor: OpenThreadsFor;
  /**
   * What a message typed in the thread does (slice 3): `off`, `visitor` (an unprefixed message reaches the
   * customer, `note:` keeps it in) or `note` (its mirror). `off` on every existing inbox: replying is a thing an
   * administrator turns on, never something a release turns on for them.
   */
  threadReplies: ThreadReplyMode;
  /** Conversations with a thread in the connected workspace that are not resolved. */
  openThreads: number;
  /** Notices waiting to go (pending, sending or failed) and held for a fix. */
  waiting: number;
  held: number;
  /** When Slack last accepted a notice for this inbox (not a test); null when none has in the 30 days sent rows are kept. */
  lastNoticeAt: string | null;
  lastTest: { id: string; state: DeliveryState; createdAt: string; sentAt: string | null; error: string | null } | null;
};

export type SlackInboxSettingsInput = {
  inboxId: string;
  expectedRevision: number;
  delivery?: SlackInboxDelivery;
  webhookUrl?: string;
  content?: SlackContent;
  mention?: SlackMention["kind"];
  mentionGroupId?: string | null;
  mentionGroupLabel?: string | null;
  mentionUserId?: string | null;
  mentionUserLabel?: string | null;
  channel?: string;
  channelLabel?: string | null;
  openThreadsFor?: OpenThreadsFor;
  threadReplies?: ThreadReplyMode;
};

const GROUP_ID = /^S[A-Z0-9]{2,30}$/;
const USER_ID = /^U[A-Z0-9]{2,30}$/;
const CHANNEL_ID = /^[CG][A-Z0-9]{2,30}$/;
// Slack's "Copy link" on a channel: https://<workspace>.slack.com/archives/<channel id>, or a message link under it.
const CHANNEL_LINK = /^https:\/\/([a-z0-9-]+(?:\.enterprise)?)\.slack\.com\/archives\/([A-Z0-9]{3,32})(?:\/[^\s]*)?$/;

/** A pasted channel link or ID, as the channel's ID and the link to it, or the sentence that says what is wrong with it. */
export function parseSlackChannel(value: string): { id: string; url: string | null } | { error: string } {
  const text = value.trim();
  if (CHANNEL_ID.test(text)) return { id: text, url: null };
  const link = CHANNEL_LINK.exec(text);
  if (!link) return { error: "Paste the channel's link: in Slack, open the channel's name, then Copy link. It starts https:// and ends /archives/C…" };
  const id = link[2]!;
  if (id.startsWith("D")) return { error: "That link is a direct message. Paste a channel's link instead." };
  if (!CHANNEL_ID.test(id)) return { error: "That link doesn't name a channel. In Slack, open the channel's name, then Copy link." };
  return { id, url: `https://${link[1]}.slack.com/archives/${id}` };
}

function invalid(message: string): AppError {
  return new AppError("invalid_slack_settings", 400, message);
}

async function requireSlackInbox(db: Database, actor: StaffUser, inboxId: string, write: boolean): Promise<StaffUser> {
  const live = await requireLiveActor(db, actor);
  if (write && live.role !== "admin") throw new AppError("auth.forbidden", 403, "Only managers can change Slack.");
  if (!(await canAccessInbox(db, live, inboxId))) throw notFound();
  if (!(await db.execute(sql`select id from inboxes where id = ${inboxId} limit 1`)).length) throw notFound();
  return live;
}

async function requireSlackAdmin(db: Database, actor: StaffUser): Promise<StaffUser> {
  const live = await requireLiveActor(db, actor);
  if (live.role !== "admin") throw new AppError("auth.forbidden", 403, "Only managers can change Slack.");
  return live;
}

type Row = {
  revision: number; delivery: SlackInboxDelivery; webhook_url_box: string | null; webhook_state: Exclude<WebhookState, "unchecked"> | null; content: SlackContent; thread_replies: ThreadReplyMode;
  mention: SlackMention["kind"]; mention_group_id: string | null; mention_group_label: string | null;
  mention_user_id: string | null; mention_user_label: string | null; mention_fell_back_at: Date | string | null;
  channel_id: string | null; channel_url: string | null; channel_label: string | null; channel_state: ChannelState; open_threads_for: OpenThreadsFor;
};

async function settingsRow(db: Database, inboxId: string): Promise<Row> {
  const rows = await db.execute(sql`
    select coalesce(s.revision, 0) as revision, coalesce(s.delivery, 'off') as delivery, s.webhook_url_box, s.webhook_state,
      coalesce(s.content, 'full') as content, coalesce(s.thread_replies, 'off') as thread_replies, coalesce(s.mention, 'none') as mention, s.mention_group_id, s.mention_group_label, s.mention_user_id, s.mention_user_label, s.mention_fell_back_at,
      s.channel_id, s.channel_url, s.channel_label, coalesce(s.channel_state, 'unchecked') as channel_state,
      coalesce(s.open_threads_for, 'needs_people') as open_threads_for
    from inboxes i left join slack_inbox_settings s on s.inbox_id = i.id where i.id = ${inboxId}`);
  const row = rows[0] as Row | undefined;
  if (!row) throw notFound();
  return { ...row, revision: Number(row.revision) };
}

async function view(db: Database, inboxId: string): Promise<SlackInboxSettingsView> {
  const row = await settingsRow(db, inboxId);
  // Each target counts its own queue: a webhook card is not told about thread deliveries, nor the reverse.
  const target = row.delivery === "app" ? "app" : "webhook";
  const counts = await db.execute(sql`
    select count(*) filter (where state in ('pending', 'sending', 'failed'))::int as waiting, count(*) filter (where state = 'held')::int as held,
      max(sent_at) filter (where state = 'sent') as last_notice_at
    from slack_deliveries where inbox_id = ${inboxId} and kind <> 'test' and target = ${target}`);
  const threads = row.delivery === "app"
    ? await db.execute(sql`
        select count(*)::int as n from slack_threads t join conversations c on c.id = t.conversation_id
        join slack_connections k on k.id = t.connection_id and k.state <> 'disconnected'
        where c.inbox_id = ${inboxId} and c.status <> 'resolved'`)
    : [];
  const tests = await db.execute(sql`
    select id, state, created_at, sent_at, last_error from slack_deliveries
    where inbox_id = ${inboxId} and kind = 'test' order by seq desc limit 1`);
  const test = tests[0] as { id: string; state: DeliveryState; created_at: string | Date; sent_at: string | Date | null; last_error: string | null } | undefined;
  const lastNoticeAt = counts[0]?.last_notice_at as string | Date | null | undefined;
  return {
    inboxId,
    revision: row.revision,
    delivery: row.delivery,
    webhookUrl: { set: row.webhook_url_box !== null, hint: row.webhook_url_box ? WEBHOOK_URL_HINT : null },
    webhookState: row.webhook_state ?? "unchecked",
    content: row.content,
    threadReplies: row.thread_replies,
    mention: row.mention,
    mentionGroupId: row.mention_group_id,
    mentionGroupLabel: row.mention_group_label,
    mentionUserId: row.mention_user_id,
    mentionUserLabel: row.mention_user_label,
    mentionFellBackAt: row.mention_fell_back_at ? new Date(row.mention_fell_back_at).toISOString() : null,
    channel: row.channel_id ? { id: row.channel_id, url: row.channel_url, label: row.channel_label, state: row.channel_state } : null,
    openThreadsFor: row.open_threads_for,
    openThreads: Number(threads[0]?.n ?? 0),
    waiting: Number(counts[0]?.waiting ?? 0),
    held: Number(counts[0]?.held ?? 0),
    lastNoticeAt: lastNoticeAt ? new Date(lastNoticeAt).toISOString() : null,
    lastTest: test ? { id: test.id, state: test.state, createdAt: new Date(test.created_at).toISOString(), sentAt: test.sent_at ? new Date(test.sent_at).toISOString() : null, error: test.last_error } : null,
  };
}

export async function getSlackInboxSettings(db: Database, actor: StaffUser, inboxId: string): Promise<SlackInboxSettingsView> {
  await requireSlackInbox(db, actor, inboxId, false);
  return view(db, inboxId);
}

// Every field is checked here, one sentence per failure; the table's checks are the last line of defence.
function merge(current: Row, input: SlackInboxSettingsInput): { next: Row; fields: string[]; newUrl: boolean } {
  const next: Row = { ...current };
  const fields: string[] = [];
  let newUrl = false;
  if (input.webhookUrl !== undefined) {
    const url = input.webhookUrl.trim();
    if (!isSlackWebhookUrl(url)) throw invalid("The webhook URL starts https://hooks.slack.com/services/. Copy it from your Slack app's Incoming Webhooks page.");
    next.webhook_url_box = sealSlackSecret(url);
    next.webhook_state = null;
    newUrl = true;
    fields.push("webhookUrl");
  }
  if (input.delivery !== undefined && input.delivery !== current.delivery) {
    next.delivery = input.delivery;
    fields.push("delivery");
  }
  if (next.delivery !== "webhook") {
    // Only a webhook inbox keeps a URL: turning notifications back on means pasting it again.
    if (next.webhook_url_box !== null) {
      next.webhook_url_box = null;
      next.webhook_state = null;
      if (!fields.includes("webhookUrl")) fields.push("webhookUrl");
    }
  } else if (!next.webhook_url_box) {
    throw invalid("Paste the incoming webhook URL to turn on Slack notices for this inbox.");
  }
  if (input.channel !== undefined) {
    const parsed = parseSlackChannel(input.channel);
    if ("error" in parsed) throw invalid(parsed.error);
    if (parsed.id !== current.channel_id || parsed.url !== current.channel_url) {
      // A new channel has not been proved: Check posts there. Threads already open stay where they are.
      if (parsed.id !== current.channel_id) next.channel_state = "unchecked";
      next.channel_id = parsed.id;
      next.channel_url = parsed.url;
      fields.push("channel");
    }
  }
  if (input.channelLabel !== undefined) {
    const label = input.channelLabel?.trim().replace(/^#/, "") || null;
    if (label !== null && label.length > 80) throw invalid("A channel label is at most 80 characters.");
    if (label !== current.channel_label) {
      next.channel_label = label;
      fields.push("channelLabel");
    }
  }
  if (next.delivery === "app" && !next.channel_id) throw invalid("Paste the channel's link to open threads there: in Slack, open the channel's name, then Copy link.");
  if (input.openThreadsFor !== undefined && input.openThreadsFor !== current.open_threads_for) {
    next.open_threads_for = input.openThreadsFor;
    fields.push("openThreadsFor");
  }
  if (input.threadReplies !== undefined && input.threadReplies !== current.thread_replies) {
    next.thread_replies = input.threadReplies;
    fields.push("threadReplies");
  }
  if (input.content !== undefined && input.content !== current.content) {
    next.content = input.content;
    fields.push("content");
  }
  // The summary level only means something where there is a card to put a summary on, and only while there is an
  // agent to write one (§12). Both are refused in a sentence rather than quietly coerced: what leaves for Slack is
  // the one setting on this page nobody should have changed for them.
  if (next.content === "summary") {
    if (next.delivery !== "app") throw invalid("The summary level needs Slack app threads: a webhook notice carries the card's first line, with no summary. Choose full text or metadata only.");
    if (!aiAvailable()) throw invalid("The summary level needs assistance configured: the summary is the agent's own. Choose full text or metadata only.");
  }
  if (input.mention !== undefined && input.mention !== current.mention) {
    next.mention = input.mention;
    fields.push("mention");
  }
  if (input.mentionGroupId !== undefined) {
    const id = input.mentionGroupId?.trim() || null;
    if (id !== null && !GROUP_ID.test(id)) throw invalid("A user group ID starts with S, such as S0123ABCD. In Slack, open the group and copy its ID.");
    if (id !== current.mention_group_id) {
      next.mention_group_id = id;
      fields.push("mentionGroupId");
    }
  }
  if (input.mentionGroupLabel !== undefined) {
    const label = input.mentionGroupLabel?.trim() || null;
    if (label !== null && label.length > 120) throw invalid("A user group's name is at most 120 characters.");
    if (label !== current.mention_group_label) {
      next.mention_group_label = label;
      if (!fields.includes("mentionGroupId")) fields.push("mentionGroupId");
    }
  }
  if (input.mentionUserId !== undefined) {
    const id = input.mentionUserId?.trim() || null;
    if (id !== null && !USER_ID.test(id)) throw invalid("A Slack member ID starts with U, such as U0123ABCD. In Slack, open the person's profile and copy their member ID.");
    if (id !== current.mention_user_id) {
      next.mention_user_id = id;
      fields.push("mentionUserId");
    }
  }
  if (input.mentionUserLabel !== undefined) {
    const label = input.mentionUserLabel?.trim() || null;
    if (label !== null && label.length > 120) throw invalid("A person's name is at most 120 characters.");
    if (label !== current.mention_user_label) {
      next.mention_user_label = label;
      if (!fields.includes("mentionUserId")) fields.push("mentionUserId");
    }
  }
  if (next.mention === "group" && !next.mention_group_id) throw invalid("Give the user group's ID to mention it, or choose another mention.");
  if (next.mention === "person" && !next.mention_user_id) throw invalid("Choose the person to mention, or choose another mention.");
  // Only the chosen kind keeps a target. A stale one left behind is a mention that comes back on its own the next
  // time somebody switches the kind back, which is the sort of thing nobody tests for and everybody is surprised by.
  if (next.mention !== "group" && (next.mention_group_id !== null || next.mention_group_label !== null)) {
    next.mention_group_id = null;
    next.mention_group_label = null;
    if (!fields.includes("mentionGroupId")) fields.push("mentionGroupId");
  }
  if (next.mention !== "person" && (next.mention_user_id !== null || next.mention_user_label !== null)) {
    next.mention_user_id = null;
    next.mention_user_label = null;
    if (!fields.includes("mentionUserId")) fields.push("mentionUserId");
  }
  return { next, fields, newUrl };
}

export async function setSlackInboxSettings(db: Database, actor: StaffUser, input: SlackInboxSettingsInput): Promise<SlackInboxSettingsView> {
  if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 0) throw invalid("Supply the revision you last read.");
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await tx.execute(sql`select id from inboxes where id = ${input.inboxId} for update`);
    const live = await requireSlackInbox(tx, actor, input.inboxId, true);
    const current = await settingsRow(tx, input.inboxId);
    if (current.revision !== input.expectedRevision) throw new AppError("slack_settings_changed", 409, "Slack settings changed. Refresh and try again.");
    const { next, fields, newUrl } = merge(current, input);
    if (!fields.length) return;
    // The other half of merge()'s summary check, which needs a row: assistance has to be on for this inbox, since
    // the summary is the agent's own (lib/slack/summary.ts says why that is stricter than the spec).
    if (next.content === "summary" && fields.includes("content") && (await policyRow(tx, input.inboxId)).mode === "off") {
      throw invalid("The summary level needs assistance on for this inbox: the summary is the agent's own. Turn it on in AI settings, or choose full text or metadata only.");
    }
    if (next.delivery === "app" && current.delivery !== "app" && !(await liveConnection(tx))) {
      throw invalid("Connect a Slack app above first: threads are posted by your own Slack app.");
    }
    await tx.execute(sql`
      insert into slack_inbox_settings (inbox_id, revision, delivery, webhook_url_box, webhook_state, content, mention, mention_group_id, mention_group_label,
        mention_user_id, mention_user_label,
        channel_id, channel_url, channel_label, channel_state, open_threads_for, thread_replies, updated_at)
      values (${input.inboxId}, 1, ${next.delivery}, ${next.webhook_url_box}, ${next.webhook_state}, ${next.content}, ${next.mention}, ${next.mention_group_id}, ${next.mention_group_label},
        ${next.mention_user_id}, ${next.mention_user_label},
        ${next.channel_id}, ${next.channel_url}, ${next.channel_label}, ${next.channel_state}, ${next.open_threads_for}, ${next.thread_replies}, now())
      on conflict (inbox_id) do update set revision = slack_inbox_settings.revision + 1, delivery = excluded.delivery,
        webhook_url_box = excluded.webhook_url_box, webhook_state = excluded.webhook_state, content = excluded.content,
        mention = excluded.mention, mention_group_id = excluded.mention_group_id, mention_group_label = excluded.mention_group_label,
        mention_user_id = excluded.mention_user_id, mention_user_label = excluded.mention_user_label,
        channel_id = excluded.channel_id, channel_url = excluded.channel_url, channel_label = excluded.channel_label,
        channel_state = excluded.channel_state, open_threads_for = excluded.open_threads_for,
        thread_replies = excluded.thread_replies, updated_at = now()`);
    // A changed mention starts over: a card still saying notices go to `@here` after the operator has fixed the
    // group is a card nobody reads twice. A notice that still cannot resolve it flags the inbox again.
    if (fields.includes("mention") || fields.includes("mentionGroupId")) {
      await tx.execute(sql`update slack_inbox_settings set mention_fell_back_at = null where inbox_id = ${input.inboxId}`);
    }
    // Nothing queued for a target the inbox no longer uses may go out: turned off, or switched between a webhook and
    // the app, the old target's queue is cancelled. Threads already open keep their mapping for a later return.
    await tx.execute(sql`
      update slack_deliveries set state = 'cancelled', last_error = 'delivery_off'
      where inbox_id = ${input.inboxId} and target <> ${next.delivery} and state in ('pending', 'failed', 'held')`);
    if (next.delivery === "webhook" && newUrl) await releaseWebhook(tx, input.inboxId);
    // Field names only: never the URL, and never a value that came from Slack.
    await tx.execute(sql`insert into audit_events (id, inbox_id, actor_user_id, action, details)
      values (${randomUUID()}, ${input.inboxId}, ${live.id}, 'slack_inbox_settings_changed', ${JSON.stringify({ fields })}::jsonb)`);
  });
  return view(db, input.inboxId);
}

/**
 * Check, for a thread inbox (spec §3.2): join the channel (a public one; a private one needs /invite first), then post
 * one line there, which proves the app can post. A post that gets through marks the channel ok and releases what was
 * held for it; a refusal marks it missing and says, in a sentence, what to do. Unlike a webhook's Send test this
 * answers at once: an administrator is waiting on the page.
 */
export async function checkSlackChannel(db: Database, backend: SlackBackend, actor: StaffUser, inboxId: string): Promise<SlackInboxSettingsView> {
  const live = await requireSlackInbox(db, actor, inboxId, true);
  const row = await settingsRow(db, inboxId);
  if (row.delivery !== "app" || !row.channel_id) throw new AppError("slack_not_configured", 409, "Save a channel for this inbox first.");
  const channelId = row.channel_id;
  const { connection, token } = await connectionToken(db);
  const inbox = await db.execute(sql`select name from inboxes where id = ${inboxId}`);
  const joined = await backend.joinChannel(token, channelId);
  if (joined.kind === "token") {
    await db.transaction(async (tx) => holdConnection(tx as unknown as Database, connection.id, "token_revoked", joined.code));
    throw new AppError("slack_token_revoked", 409, "Slack no longer accepts this app's token. Paste a new one first.");
  }
  if (joined.kind === "retry" || joined.kind === "rate_limited") throw new AppError("slack_unavailable", 503, "Slack didn't answer just now. Press Check again in a minute.");
  // A private channel cannot be joined, only invited to; the post below says whether the app is in it.
  const posted = await backend.post(token, {
    channel: channelId,
    message: renderChannelNotice({ inboxName: String(inbox[0]?.name ?? ""), openThreadsFor: row.open_threads_for, baseUrl: config().BASE_URL }),
  });
  const outcome = posted.kind === "ok" ? "ok" : "code" in posted ? posted.code : posted.kind;
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    if (posted.kind === "ok") {
      await releaseChannel(tx, connection.id, channelId);
      const name = joined.kind === "ok" ? joined.value.name : null;
      if (name && !row.channel_label) await tx.execute(sql`update slack_inbox_settings set channel_label = ${name.slice(0, 80)} where inbox_id = ${inboxId} and channel_label is null`);
      // The channel's own pace: the worker's next post there waits its turn behind this one.
      await tx.execute(sql`
        insert into slack_pacing (connection_key, channel_key, next_post_at) values (${connection.id}, ${channelId}, clock_timestamp() + interval '1.1 seconds')
        on conflict (connection_key, channel_key) do update set next_post_at = greatest(slack_pacing.next_post_at, excluded.next_post_at)`);
    } else if (posted.kind === "channel") {
      await holdChannel(tx, connection.id, channelId, posted.code);
    } else if (posted.kind === "token") {
      await holdConnection(tx, connection.id, "token_revoked", posted.code);
    }
    await tx.execute(sql`insert into audit_events (id, inbox_id, actor_user_id, action, details)
      values (${randomUUID()}, ${inboxId}, ${live.id}, 'slack_channel_checked', ${JSON.stringify({ target: "app", outcome })}::jsonb)`);
  });
  if (posted.kind === "ok") return view(db, inboxId);
  if (posted.kind === "token") throw new AppError("slack_token_revoked", 409, "Slack no longer accepts this app's token. Paste a new one first.");
  if (posted.kind === "channel") throw new AppError("slack_channel_unavailable", 409, channelRefusal(posted.code));
  if (posted.kind === "retry" || posted.kind === "rate_limited") throw new AppError("slack_unavailable", 503, "Slack didn't answer just now. Press Check again in a minute.");
  throw new AppError("slack_channel_unavailable", 409, "Slack refused the check message. Press Check again, or choose another channel.");
}

function channelRefusal(code: string): string {
  if (code === "is_archived" || code === "is_inactive") return "This channel is archived. Unarchive it in Slack or choose another channel, then press Check.";
  if (code.startsWith("restricted_action")) return "A workspace setting stops apps posting in this channel. Choose another channel, or ask a Slack admin, then press Check.";
  return "Culpeo can't post in this channel. For a private channel, run /invite with your Slack app's name in the channel first; for a public one, check the link. Then press Check again.";
}

/** Send test: queues one sample notice for the worker, which records how Slack answered (spec §3.2). */
export async function queueSlackTest(db: Database, actor: StaffUser, inboxId: string): Promise<SlackInboxSettingsView> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await tx.execute(sql`select id from inboxes where id = ${inboxId} for update`);
    const live = await requireSlackInbox(tx, actor, inboxId, true);
    const row = await settingsRow(tx, inboxId);
    if (row.delivery !== "webhook" || !row.webhook_url_box) throw new AppError("slack_not_configured", 409, "Save a webhook URL for this inbox first.");
    // One test at a time: a second press while the first is on its way changes nothing.
    const pending = await tx.execute(sql`select 1 from slack_deliveries where inbox_id = ${inboxId} and kind = 'test' and state in ('pending', 'sending', 'failed') limit 1`);
    if (pending.length) return;
    await tx.execute(sql`
      insert into slack_deliveries (id, inbox_id, conversation_id, target, channel_key, kind, ref)
      values (${randomUUID()}, ${inboxId}, null, 'webhook', ${webhookChannelKey(inboxId)}, 'test', ${JSON.stringify({ requestedBy: live.id })}::jsonb)`);
  });
  return view(db, inboxId);
}

export type SlackDeliveryView = {
  id: string;
  inboxId: string;
  inboxName: string;
  conversationId: string | null;
  kind: string;
  state: DeliveryState;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string;
  createdAt: string;
};

/** Unsent updates (spec §7): everything still waiting, failed, held or dead, oldest first. */
export async function listSlackDeliveries(db: Database, actor: StaffUser): Promise<SlackDeliveryView[]> {
  await requireSlackAdmin(db, actor);
  const rows = await db.execute(sql`
    select d.id, d.inbox_id, i.name as inbox_name, d.conversation_id, d.kind, d.state, d.attempts, d.last_error, d.next_attempt_at, d.created_at
    from slack_deliveries d join inboxes i on i.id = d.inbox_id
    where d.kind <> 'test' and d.state in ('pending', 'sending', 'failed', 'held', 'dead')
    order by d.seq limit 100`);
  return rows.map((value) => {
    const row = value as { id: string; inbox_id: string; inbox_name: string; conversation_id: string | null; kind: string; state: DeliveryState; attempts: number; last_error: string | null; next_attempt_at: string | Date; created_at: string | Date };
    return {
      id: row.id, inboxId: row.inbox_id, inboxName: row.inbox_name, conversationId: row.conversation_id, kind: row.kind, state: row.state,
      attempts: Number(row.attempts), lastError: row.last_error, nextAttemptAt: new Date(row.next_attempt_at).toISOString(), createdAt: new Date(row.created_at).toISOString(),
    };
  });
}

/** Retry now puts a failed, held or dead delivery back at the front of its turn; Discard means it is never sent. */
export async function actOnSlackDelivery(db: Database, actor: StaffUser, deliveryId: string, action: "retry" | "discard"): Promise<SlackDeliveryView[]> {
  await requireSlackAdmin(db, actor);
  const changed = action === "retry"
    ? await db.execute(sql`
        update slack_deliveries set state = 'pending', next_attempt_at = clock_timestamp()
        where id = ${deliveryId} and kind <> 'test' and state in ('failed', 'held', 'dead') returning id`)
    : await db.execute(sql`
        update slack_deliveries set state = 'cancelled', last_error = 'discarded'
        where id = ${deliveryId} and kind <> 'test' and state in ('pending', 'failed', 'held', 'dead') returning id`);
  if (!changed.length) {
    const exists = await db.execute(sql`select 1 from slack_deliveries where id = ${deliveryId}`);
    if (!exists.length) throw notFound();
    throw new AppError("slack_delivery_changed", 409, "This update changed state. Refresh the list.");
  }
  return listSlackDeliveries(db, actor);
}

