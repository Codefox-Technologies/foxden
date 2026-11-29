import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import type { SlackBackend } from "./backend";
import type { SlackMention } from "./render";
import { openSlackSecret } from "./secrets";

// A group mention that names no group, resolved at send time.
//
// Measured on the live workspace: `<!subteam^S0NOTAREALGROUP>` posted to a real channel came
// back `ok`, appeared in the channel, and notified nobody. Nothing in the answer distinguishes it from a working
// mention, so a group deleted after it was configured — or mistyped where Culpeo could not list the groups to pick
// from — turns every "needs people" notice into a message no human is told about.
//
// So a group mention is checked against `usergroups.list` before the notice renders, and a group this workspace
// does not have becomes `@here`: louder than the operator chose, and the one mention that certainly reaches the
// people in the channel. The inbox's card on Settings › Slack then says it happened and since when
// (`mention_fell_back_at`, migration 0027), which is the same place a missing channel and a rejected webhook are
// said. Opting out means choosing a mention that is not a group; there is no setting for "fall back to nobody",
// because the whole point of the notice is that somebody sees it.
//
// What this will never do is stop a notice. Only one answer changes the mention — Slack listed the groups and this
// one is not among them. No connection to ask with, the optional `usergroups:read` scope declined, a 5xx, a
// timeout: each leaves the mention exactly as configured and posts it. A Slack outage must not rewrite what a
// channel gets, and a notice mentioning the wrong people still beats a notice nobody gets.

/**
 * How long one workspace's group list is reused. A notice is a hot path — `usergroups.list` per notice would be a
 * Slack call per conversation — and the list changes about as often as a team is reorganised.
 *
 * ponytail: per worker process, not shared. A second worker costs a second call per window, which is the right
 * price for needing no table; move it to a row beside `slack_pacing` if the call count ever shows up.
 */
export const SLACK_GROUPS_CACHE_MS = 5 * 60 * 1000;

/** `ids` is null for "Slack would not say": cached too, so an outage costs one call a window, not one a notice. */
type CacheEntry = { ids: Set<string> | null; readAt: number };
const lists = new Map<string, CacheEntry>();

/** Test seam. Keyed by connection row, so a reconnect to another workspace never reads this one's list. */
export function forgetSlackUserGroups(): void {
  lists.clear();
}

/** The three columns both send paths read; `InboxSlack` and `InboxApp` each carry them. */
export type MentionColumns = { mention: SlackMention["kind"]; mention_group_id: string | null; mention_user_id: string | null };

const HERE: MentionColumns = { mention: "here", mention_group_id: null, mention_user_id: null };

/** The connected workspace's bot token, or null when there is nothing to ask Slack with (a webhook-only install). */
async function workspace(db: Database): Promise<{ id: string; token: string } | null> {
  const rows = await db.execute(sql`select id, bot_token_box from slack_connections where state = 'active' limit 1`);
  const row = rows[0] as { id: string; bot_token_box: string | null } | undefined;
  if (!row?.bot_token_box) return null;
  const token = openSlackSecret(row.bot_token_box);
  return token ? { id: row.id, token } : null;
}

async function groupIds(backend: SlackBackend, where: { id: string; token: string }, now: number): Promise<Set<string> | null> {
  const cached = lists.get(where.id);
  if (cached && now - cached.readAt < SLACK_GROUPS_CACHE_MS) return cached.ids;
  const outcome = await backend.listUserGroups(where.token);
  const ids = outcome.kind === "ok" ? new Set(outcome.value.map((group) => group.id)) : null;
  lists.set(where.id, { ids, readAt: now });
  return ids;
}

/**
 * The mention columns to render this inbox's notice with: the row's own, or `@here` when it mentions a user group
 * the workspace does not have. Spread over the row (`{ ...inbox, ...resolved }`) by the caller.
 *
 * Writes outside any transaction on purpose: the flag is about the inbox, not about this one delivery, and a
 * delivery that is then held or retried should not take the operator's only warning with it.
 */
export async function resolveGroupMention(db: Database, backend: SlackBackend, inboxId: string, inbox: MentionColumns): Promise<MentionColumns> {
  if (inbox.mention !== "group" || !inbox.mention_group_id) return inbox;
  const where = await workspace(db);
  if (!where) return inbox;
  const ids = await groupIds(backend, where, Date.now());
  if (!ids) return inbox;
  if (ids.has(inbox.mention_group_id)) {
    // It resolves again — recreated in Slack, or a different group chosen. The card stops saying otherwise.
    await db.execute(sql`update slack_inbox_settings set mention_fell_back_at = null where inbox_id = ${inboxId} and mention_fell_back_at is not null`);
    return inbox;
  }
  const flagged = await db.execute(sql`
    update slack_inbox_settings set mention_fell_back_at = clock_timestamp()
    where inbox_id = ${inboxId} and mention_fell_back_at is null returning inbox_id`);
  // Once per spell, like holdWebhook's: every notice while it lasts would bury the line that says it started.
  if (flagged.length) {
    await db.execute(sql`insert into audit_events (id, inbox_id, action, details)
      values (${randomUUID()}, ${inboxId}, 'slack_mention_fell_back', ${JSON.stringify({ from: "group", to: "here" })}::jsonb)`);
  }
  return HERE;
}
