import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { canAccessInbox, notFound, requireLiveActor } from "@/lib/domain/access";
import { AppError } from "@/lib/errors";
import type { ThreadReplyMode } from "./reply";
import type { SlackBackend } from "./backend";
import { connectionToken, liveConnection } from "./connection";
import { holdChannel, holdConnection, releaseChannel } from "./outbox";
import { renderChannelNotice, type SlackContent, type SlackMention } from "./render";
import { contentLevel, mentionKind } from "./stored";

// Per-inbox Slack settings (spec §4, §5.8): one row per inbox, read with defaults when absent (revision 0) and
// written by an active administrator with the revision they last read.

type SlackInboxDelivery = "off" | "app";
type ChannelState = "unchecked" | "ok" | "missing";

export type SlackInboxSettingsView = {
  inboxId: string;
  revision: number;
  delivery: SlackInboxDelivery;
  /** The inbox last posted through an incoming webhook, which Culpeo no longer uses, so nothing reaches Slack now. */
  webhookRetired: boolean;
  content: SlackContent;
  mention: SlackMention;
  /** Where new threads open, and whether Check has proved Culpeo can post there. */
  channel: { id: string; url: string | null; label: string | null; state: ChannelState } | null;
  /** `off` until an administrator turns it on, never a release. */
  threadReplies: ThreadReplyMode;
  /** Conversations with a thread in the connected workspace that are not resolved. */
  openThreads: number;
  /** Notices waiting to go (pending, sending or failed) and held for a fix. */
  waiting: number;
  held: number;
  /** When Slack last accepted a notice for this inbox; null when none has in the 30 days sent rows are kept. */
  lastNoticeAt: string | null;
};

type SlackInboxSettingsInput = {
  inboxId: string;
  expectedRevision: number;
  delivery?: SlackInboxDelivery;
  content?: SlackContent;
  mention?: SlackMention;
  channel?: string;
  threadReplies?: ThreadReplyMode;
};

const CHANNEL_ID = /^[CG][A-Z0-9]{2,30}$/;
// Slack's "Copy link" on a channel: https://<workspace>.slack.com/archives/<channel id>, or a message link under it.
const CHANNEL_LINK = /^https:\/\/([a-z0-9-]+(?:\.enterprise)?)\.slack\.com\/archives\/([A-Z0-9]{3,32})(?:\/[^\s]*)?$/;

/** A pasted channel link or ID, as the channel's ID and the link to it, or the sentence that says what is wrong with it. */
function parseSlackChannel(value: string): { id: string; url: string | null } | { error: string } {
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

type Row = {
  revision: number; delivery: SlackInboxDelivery; webhook_retired: boolean; content: SlackContent; mention: SlackMention; thread_replies: ThreadReplyMode;
  channel_id: string | null; channel_url: string | null; channel_label: string | null; channel_state: ChannelState;
};

async function settingsRow(db: Database, inboxId: string): Promise<Row> {
  const rows = await db.execute(sql`
    select coalesce(s.revision, 0) as revision, coalesce(s.delivery, 'off') as delivery, coalesce(s.content, 'full') as content,
      coalesce(s.mention, 'none') as mention, coalesce(s.thread_replies, 'off') as thread_replies,
      s.channel_id, s.channel_url, s.channel_label, coalesce(s.channel_state, 'unchecked') as channel_state
    from inboxes i left join slack_inbox_settings s on s.inbox_id = i.id where i.id = ${inboxId}`);
  const row = rows[0] as (Omit<Row, "delivery" | "webhook_retired" | "content" | "mention"> & { delivery: string; content: string; mention: string }) | undefined;
  if (!row) throw notFound();
  return {
    ...row, revision: Number(row.revision), delivery: row.delivery === "app" ? "app" : "off", webhook_retired: row.delivery === "webhook",
    content: contentLevel(row.content), mention: mentionKind(row.mention),
  };
}

async function view(db: Database, inboxId: string): Promise<SlackInboxSettingsView> {
  const row = await settingsRow(db, inboxId);
  const counts = await db.execute(sql`
    select count(*) filter (where state in ('pending', 'sending', 'failed'))::int as waiting, count(*) filter (where state = 'held')::int as held,
      max(sent_at) filter (where state = 'sent') as last_notice_at
    from slack_deliveries where inbox_id = ${inboxId} and target = 'app'`);
  const threads = row.delivery === "app"
    ? await db.execute(sql`
        select count(*)::int as n from slack_threads t join conversations c on c.id = t.conversation_id
        join slack_connections k on k.id = t.connection_id and k.state <> 'disconnected'
        where c.inbox_id = ${inboxId} and c.status <> 'resolved'`)
    : [];
  const lastNoticeAt = counts[0]?.last_notice_at as string | Date | null | undefined;
  return {
    inboxId,
    revision: row.revision,
    delivery: row.delivery,
    webhookRetired: row.webhook_retired,
    content: row.content,
    threadReplies: row.thread_replies,
    mention: row.mention,
    channel: row.channel_id ? { id: row.channel_id, url: row.channel_url, label: row.channel_label, state: row.channel_state } : null,
    openThreads: Number(threads[0]?.n ?? 0),
    waiting: Number(counts[0]?.waiting ?? 0),
    held: Number(counts[0]?.held ?? 0),
    lastNoticeAt: lastNoticeAt ? new Date(lastNoticeAt).toISOString() : null,
  };
}

export async function getSlackInboxSettings(db: Database, actor: StaffUser, inboxId: string): Promise<SlackInboxSettingsView> {
  await requireSlackInbox(db, actor, inboxId, false);
  return view(db, inboxId);
}

// Every field is checked here, one sentence per failure; the table's checks are the last line of defence.
function merge(current: Row, input: SlackInboxSettingsInput): { next: Row; fields: string[] } {
  const next: Row = { ...current };
  const fields: string[] = [];
  // Saving Off over a retired webhook is a change too: it puts the row at rest.
  if (input.delivery !== undefined && (input.delivery !== current.delivery || current.webhook_retired)) {
    next.delivery = input.delivery;
    fields.push("delivery");
  }
  if (input.channel !== undefined) {
    const parsed = parseSlackChannel(input.channel);
    if ("error" in parsed) throw invalid(parsed.error);
    if (parsed.id !== current.channel_id || parsed.url !== current.channel_url) {
      // A new channel has not been proved: Check posts there. Threads already open stay where they are.
      // Its name comes with the Check.
      if (parsed.id !== current.channel_id) {
        next.channel_state = "unchecked";
        next.channel_label = null;
      }
      next.channel_id = parsed.id;
      next.channel_url = parsed.url;
      fields.push("channel");
    }
  }
  if (next.delivery === "app" && !next.channel_id) throw invalid("Paste the channel's link to open threads there: in Slack, open the channel's name, then Copy link.");
  if (input.threadReplies !== undefined && input.threadReplies !== current.thread_replies) {
    next.thread_replies = input.threadReplies;
    fields.push("threadReplies");
  }
  if (input.content !== undefined && input.content !== current.content) {
    next.content = input.content;
    fields.push("content");
  }
  if (input.mention !== undefined && input.mention !== current.mention) {
    next.mention = input.mention;
    fields.push("mention");
  }
  return { next, fields };
}

export async function setSlackInboxSettings(db: Database, actor: StaffUser, input: SlackInboxSettingsInput): Promise<SlackInboxSettingsView> {
  if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 0) throw invalid("Supply the revision you last read.");
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await tx.execute(sql`select id from inboxes where id = ${input.inboxId} for update`);
    const live = await requireSlackInbox(tx, actor, input.inboxId, true);
    const current = await settingsRow(tx, input.inboxId);
    if (current.revision !== input.expectedRevision) throw new AppError("slack_settings_changed", 409, "Slack settings changed. Refresh and try again.");
    const { next, fields } = merge(current, input);
    if (!fields.length) return;
    if (next.delivery === "app" && current.delivery !== "app" && !(await liveConnection(tx))) {
      throw invalid("Connect a Slack app first: threads are posted by your own Slack app.");
    }
    await tx.execute(sql`
      insert into slack_inbox_settings (inbox_id, revision, delivery, content, mention, channel_id, channel_url, channel_label, channel_state, thread_replies, updated_at)
      values (${input.inboxId}, 1, ${next.delivery}, ${next.content}, ${next.mention},
        ${next.channel_id}, ${next.channel_url}, ${next.channel_label}, ${next.channel_state}, ${next.thread_replies}, now())
      on conflict (inbox_id) do update set revision = slack_inbox_settings.revision + 1, delivery = excluded.delivery, content = excluded.content,
        mention = excluded.mention, channel_id = excluded.channel_id, channel_url = excluded.channel_url, channel_label = excluded.channel_label,
        channel_state = excluded.channel_state, thread_replies = excluded.thread_replies, updated_at = now(),
        -- What earlier versions stored beside a choice that is gone (./stored.ts); the table allows it only with that choice.
        webhook_url_box = null, webhook_state = null, mention_group_id = null, mention_group_label = null,
        mention_user_id = null, mention_user_label = null, mention_fell_back_at = null`);
    // Turned off, nothing still queued may go out. Threads already open keep their mapping for a later return.
    await tx.execute(sql`
      update slack_deliveries set state = 'cancelled', last_error = 'delivery_off'
      where inbox_id = ${input.inboxId} and target <> ${next.delivery} and state in ('pending', 'failed', 'held')`);
    // Field names only: never a value that came from Slack.
    await tx.execute(sql`insert into audit_events (id, inbox_id, actor_user_id, action, details)
      values (${randomUUID()}, ${input.inboxId}, ${live.id}, 'slack_inbox_settings_changed', ${JSON.stringify({ fields })}::jsonb)`);
  });
  return view(db, input.inboxId);
}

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
    message: renderChannelNotice({ inboxName: String(inbox[0]?.name ?? ""), inboxId, baseUrl: config().BASE_URL }),
  });
  const outcome = posted.kind === "ok" ? "ok" : "code" in posted ? posted.code : posted.kind;
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    if (posted.kind === "ok") {
      await releaseChannel(tx, connection.id, channelId);
      const name = joined.kind === "ok" ? joined.value.name : null;
      if (name) await tx.execute(sql`update slack_inbox_settings set channel_label = ${name.slice(0, 80)} where inbox_id = ${inboxId}`);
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
