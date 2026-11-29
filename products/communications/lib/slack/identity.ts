import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import type { SlackBackend, SlackUserProfile } from "./backend";

// Who wrote a thread reply (spec §5.4, the Workspace and Identity rows).
//
// This is the gate in front of everything a Slack message can do: a reply is relayed *as* a Culpeo account, so until
// an author resolves to one, nothing they type can reach a visitor or appear in the inbox. It fails closed — every
// uncertainty is a refusal with words the author reads in the thread, never a guess.

/** users.info is cached 15 minutes (§5.4): long enough that a burst of replies is one call, short enough that a
 * changed address or a deactivated member is noticed while somebody is still in the thread. */
export const SLACK_PROFILE_CACHE_MS = 15 * 60 * 1000;

type CacheEntry = { profile: SlackUserProfile; readAt: number };
const profiles = new Map<string, CacheEntry>();

/** Test seam, and what a disconnect calls: a stale profile must not outlive the workspace it came from. */
export function forgetSlackProfiles(): void {
  profiles.clear();
}

export type SlackAuthor =
  /** `actor` is the real row, so the caller hands the domain a StaffUser rather than assembling one. */
  | { outcome: "ok"; actor: StaffUser; linked: boolean }
  | { outcome: "refused"; reason: SlackAuthorRefusal; words: string[] };

export type SlackAuthorRefusal =
  | "foreign_workspace"
  | "bot"
  | "no_email"
  | "no_account"
  | "profile_unavailable";

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * The author's Slack profile, from the cache or Slack.
 *
 * A failed call is not cached: the next reply tries again rather than inheriting a minute of silence. A `refused`
 * (`user_not_found`) and a `token`/`retry` outcome are different things to the caller — one can never succeed, the
 * other should be retried — so the distinction is preserved rather than collapsed to null.
 */
async function readProfile(
  backend: SlackBackend,
  token: string,
  slackUserId: string,
  connectionId: string,
  now: number,
): Promise<{ profile: SlackUserProfile } | { retry: boolean }> {
  const key = `${connectionId}:${slackUserId}`;
  const cached = profiles.get(key);
  if (cached && now - cached.readAt < SLACK_PROFILE_CACHE_MS) return { profile: cached.profile };

  const outcome = await backend.userProfile(token, slackUserId);
  if (outcome.kind !== "ok") return { retry: outcome.kind !== "refused" };
  profiles.set(key, { profile: outcome.value, readAt: now });
  return { profile: outcome.value };
}

/**
 * The Culpeo account this Slack member is, for this inbox.
 *
 * Order is deliberate. The workspace check comes before the identity one, because a Slack Connect member of another
 * organisation should be told that plainly rather than being told to ask an administrator for an account they must
 * not have. The email match comes last and is exact: `users.info` gives an address, and only an `active` Culpeo
 * account with exactly that address, holding the inbox, may be spoken for.
 *
 * A link is written on the first successful match and audited. It is dropped — here, not by a sweep — when the Slack
 * address has changed or the Culpeo account is no longer eligible, so the row never outlives the fact it recorded.
 */
export async function resolveSlackAuthor(
  db: Database,
  backend: SlackBackend,
  input: {
    connectionId: string;
    teamId: string;
    token: string;
    slackUserId: string;
    inboxId: string;
    conversationId: string;
    now?: number;
  },
): Promise<SlackAuthor> {
  const now = input.now ?? Date.now();
  const read = await readProfile(backend, input.token, input.slackUserId, input.connectionId, now);
  if (!("profile" in read)) {
    return {
      outcome: "refused",
      reason: "profile_unavailable",
      // Deliberately not "ask an administrator": nothing is wrong with their account, and a retry may well work.
      words: ["Not sent. Culpeo couldn't check who you are in Slack just now. Try again in a moment."],
    };
  }
  const profile = read.profile;

  // Another app's message, or our own, never relays. The worker already filters our bot, but a different app
  // posting into the thread would otherwise be resolved by whatever address its profile carries.
  if (profile.isBot) {
    return { outcome: "refused", reason: "bot", words: ["Not sent. Only people can reply to visitors."] };
  }
  // A Slack Connect guest from another organisation. `teamId` null means Slack did not say, which is not a match.
  if (profile.teamId !== input.teamId) {
    return {
      outcome: "refused",
      reason: "foreign_workspace",
      words: ["Not sent. Only members of this workspace can reply to visitors."],
    };
  }

  const inboxName = await inboxLabel(db, input.inboxId);
  const askAnAdmin = `Ask someone who can manage Culpeo to add you with the email address your Slack account uses.`;

  if (!profile.email || profile.deleted) {
    await dropLink(db, input.connectionId, input.slackUserId);
    return {
      outcome: "refused",
      reason: "no_email",
      words: [`Not sent. Culpeo can't tell which account is yours: Slack didn't share an email address for you.`, askAnAdmin],
    };
  }
  const email = normalizeEmail(profile.email);

  // An existing link still has to agree with the address Slack gives today, and with the account's own state: a
  // person who left the team, or whose address changed, must not keep relaying on yesterday's row.
  const linked = await db.execute(sql`
    select l.user_id, l.email as link_email, u.email, u.name, u.role, u.status, u.kind
    from slack_user_links l join users u on u.id = l.user_id
    where l.connection_id = ${input.connectionId} and l.slack_user_id = ${input.slackUserId}
    limit 1`);
  const existing = linked[0] as
    | { user_id: string; link_email: string; email: string; name: string; role: StaffUser["role"]; status: StaffUser["status"]; kind: string }
    | undefined;
  if (existing) {
    const stillGood = existing.link_email === email && existing.status === "active" && existing.kind === "person"
      && (existing.role === "admin" || (await holdsInbox(db, existing.user_id, input.inboxId)));
    if (stillGood) {
      return {
        outcome: "ok",
        actor: { id: existing.user_id, email: existing.email, name: existing.name, role: existing.role, status: existing.status },
        linked: false,
      };
    }
    await dropLink(db, input.connectionId, input.slackUserId);
  }

  const matches = await db.execute(sql`
    select id, email, name, role, status from users
    where email = ${email} and status = 'active' and kind = 'person'
      and (role = 'admin' or exists (select 1 from inbox_grants g where g.inbox_id = ${input.inboxId} and g.user_id = users.id))
    limit 1`);
  const account = matches[0] as
    | { id: string; email: string; name: string; role: StaffUser["role"]; status: StaffUser["status"] }
    | undefined;
  if (!account) {
    return {
      outcome: "refused",
      reason: "no_account",
      words: [
        `Not sent. Your Slack account isn't linked to an active Culpeo account with access to the ${inboxName} inbox.`,
        askAnAdmin,
      ],
    };
  }

  // One Slack account per Culpeo account per workspace (0020's unique index). A second Slack member claiming the
  // same Culpeo account replaces the older link rather than failing: the address is the authority, and two Slack
  // accounts sharing one verified address is the person themselves.
  await db.execute(sql`
    insert into slack_user_links (connection_id, slack_user_id, user_id, email)
    values (${input.connectionId}, ${input.slackUserId}, ${account.id}::uuid, ${email})
    on conflict (connection_id, user_id) do update
      set slack_user_id = excluded.slack_user_id, email = excluded.email, linked_at = now()`);
  await db.execute(sql`
    insert into audit_events (id, conversation_id, actor_user_id, action, details)
    values (${randomUUID()}, ${input.conversationId}, ${account.id}::uuid, 'slack_user_linked',
      ${JSON.stringify({ slackUserId: input.slackUserId })}::jsonb)`);

  return {
    outcome: "ok",
    actor: { id: account.id, email: account.email, name: account.name, role: account.role, status: account.status },
    linked: true,
  };
}

async function holdsInbox(db: Database, userId: string, inboxId: string): Promise<boolean> {
  const rows = await db.execute(sql`select 1 from inbox_grants where inbox_id = ${inboxId} and user_id = ${userId}::uuid limit 1`);
  return rows.length > 0;
}

async function dropLink(db: Database, connectionId: string, slackUserId: string): Promise<void> {
  await db.execute(sql`delete from slack_user_links where connection_id = ${connectionId} and slack_user_id = ${slackUserId}`);
}

/** The inbox's name, for the refusal a person reads in Slack. Falls back to a word rather than an id. */
async function inboxLabel(db: Database, inboxId: string): Promise<string> {
  const rows = await db.execute(sql`select name from inboxes where id = ${inboxId} limit 1`);
  const name = rows[0]?.name;
  return typeof name === "string" && name.trim() ? name.trim() : "this";
}
