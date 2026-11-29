import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { requireLiveActor } from "@/lib/domain/access";
import { AppError } from "@/lib/errors";
import type { SlackBackend, SlackIdentity, SlackMember, SlackUserGroup, WebApiOutcome } from "./backend";
import { holdConnection, releaseConnection, releaseSlackInbound } from "./outbox";
import { appManifestRefusal, manifestFor } from "./manifest";
import { openSlackSecret, sealSlackSecret } from "./secrets";

// The Slack app connection (spec §3.2, §4, §5.2, §7): one workspace per instance, the operator's own app, its bot
// token and signing secret pasted in Settings › Slack. Culpeo checks the token with Slack (auth.test) before storing
// anything, stores both as AES-256-GCM boxes, and never returns, logs or audits either: the API answers `set: true`.

export type SlackConnectionState = "not_connected" | "active" | "token_revoked" | "unreadable";

export type SlackTransport = "http" | "socket";

export type SlackConnectionView = {
  /** 0 until a connection exists; every write sends the revision it last read. */
  revision: number;
  state: SlackConnectionState;
  /** How Slack reaches Culpeo: its own Request URLs, or a socket this instance's worker opens (§5.7). */
  transport: SlackTransport;
  /** Slack sends events only to an https:// address: on an http:// instance HTTPS transport cannot be chosen. */
  httpsAvailable: boolean;
  requestUrls: { events: string; interactivity: string };
  appToken: { set: boolean };
  /** When the worker last held a socket open; null on HTTPS, and read by §7's degraded line. */
  socketSeenAt: string | null;
  workspace: { id: string; name: string } | null;
  bot: { userId: string; id: string } | null;
  botToken: { set: boolean };
  signingSecret: { set: boolean };
  connectedBy: string | null;
  connectedAt: string | null;
  urlVerifiedAt: string | null;
  lastEventAt: string | null;
  /** Thread deliveries waiting (pending, sending or failed) and held for a fix, and when the oldest waiting one was queued. */
  waiting: number;
  held: number;
  oldestWaitingAt: string | null;
  /** The degraded conditions of §7, each null while it does not hold. */
  degraded: {
    slow: { waiting: number; oldest: string } | null;
    noEvents: { posted: number; since: string } | null;
    badSignatureAt: string | null;
    /** Socket Mode only: no worker has held a socket open for over two minutes, so nothing can come back (§7). */
    socketSilentSince: string | null;
  };
  lastError: string | null;
};

export const SLOW_AFTER_SECONDS = 120;
export const SILENCE_WINDOW_MINUTES = 10;
export const SILENCE_POSTS = 3;

type ConnectionRow = {
  id: string;
  app_token_box: string | null;
  socket_seen_at: Date | string | null;
  state: "active" | "token_revoked" | "unreadable" | "disconnected";
  transport: "http" | "socket";
  team_id: string;
  team_name: string;
  bot_user_id: string;
  bot_id: string;
  bot_token_box: string | null;
  signing_secret_box: string | null;
  connected_by: string | null;
  connected_at: Date | string;
  url_verified_at: Date | string | null;
  last_event_at: Date | string | null;
  last_error: string | null;
  last_error_at: Date | string | null;
  revision: number;
};

const iso = (value: Date | string | null | undefined) => (value ? new Date(value).toISOString() : null);

/** The connection that is not disconnected, if there is one (at most one: slack_connections_live_idx). */
export async function liveConnection(db: Database, lock = false): Promise<ConnectionRow | null> {
  const rows = await db.execute(sql`select * from slack_connections where state <> 'disconnected' limit 1 ${lock ? sql`for update` : sql.empty()}`);
  return (rows[0] as ConnectionRow | undefined) ?? null;
}

export function httpsAvailable(): boolean {
  return new URL(config().BASE_URL).protocol === "https:";
}

export function requestUrls(): { events: string; interactivity: string } {
  const base = config().BASE_URL.replace(/\/+$/, "");
  return { events: `${base}/api/slack/events`, interactivity: `${base}/api/slack/interactivity` };
}

async function requireSlackAdmin(db: Database, actor: StaffUser): Promise<StaffUser> {
  const live = await requireLiveActor(db, actor);
  if (live.role !== "admin") throw new AppError("auth.forbidden", 403, "Only managers can change Slack.");
  return live;
}

/**
 * The generated app manifest and Slack's create link for it (spec §8), for whoever is setting Slack up.
 *
 * Extracted from the route when the same thing was wanted over MCP: the administrator check and the HTTPS refusal
 * are the interesting part, and two copies of a refusal is one copy that goes stale. Socket Mode needs no
 * reachable address — which is what it is for — so only the HTTPS app is refused on an http:// origin.
 */
export async function slackManifestFor(db: Database, actor: StaffUser, query: { variant: "app" | "socket" | "notifications"; name?: string }) {
  await requireSlackAdmin(db, actor);
  if (query.variant === "app") {
    const refusal = appManifestRefusal(config().BASE_URL);
    if (refusal) throw new AppError("slack_https_required", 409, refusal);
  }
  return manifestFor(query.variant, { origin: config().BASE_URL, name: query.name });
}

async function view(db: Database): Promise<SlackConnectionView> {
  const row = await liveConnection(db);
  const base = { httpsAvailable: httpsAvailable(), requestUrls: requestUrls() };
  if (!row) {
    return {
      // Not connected yet: HTTPS where Slack can reach this instance, Socket Mode on an http:// one, where it is
      // the only transport that can work (the HTTPS option is disabled there, and its manifest is refused).
      ...base, transport: base.httpsAvailable ? "http" : "socket", revision: 0, state: "not_connected", workspace: null, bot: null,
      botToken: { set: false }, signingSecret: { set: false }, appToken: { set: false }, socketSeenAt: null,
      connectedBy: null, connectedAt: null, urlVerifiedAt: null, lastEventAt: null, waiting: 0, held: 0, oldestWaitingAt: null,
      degraded: { slow: null, noEvents: null, badSignatureAt: null, socketSilentSince: null }, lastError: null,
    };
  }
  const counts = await db.execute(sql`
    select count(*) filter (where state in ('pending', 'sending', 'failed'))::int as waiting, count(*) filter (where state = 'held')::int as held,
      min(created_at) filter (where state in ('pending', 'sending', 'failed')) as oldest,
      count(*) filter (where state in ('pending', 'sending', 'failed') and created_at < clock_timestamp() - make_interval(secs => ${SLOW_AFTER_SECONDS})) ::int as slow
    from slack_deliveries where connection_id = ${row.id} and target = 'app'`);
  // Culpeo's own posts come back as events, so posts with no event at all since means inbound is broken (§7).
  const posts = await db.execute(sql`
    select count(*)::int as posted, min(sent_at) as since from slack_deliveries
    where connection_id = ${row.id} and target = 'app' and state = 'sent' and kind <> 'card'
      and sent_at > clock_timestamp() - make_interval(mins => ${SILENCE_WINDOW_MINUTES})`);
  const connector = row.connected_by ? await db.execute(sql`select name from users where id = ${row.connected_by}`) : [];
  const c = counts[0] ?? {};
  const posted = Number(posts[0]?.posted ?? 0);
  const since = posts[0]?.since as Date | string | null | undefined;
  const silent = posted >= SILENCE_POSTS && since && (!row.last_event_at || new Date(row.last_event_at) < new Date(since));
  const badSignature = row.last_error === "bad_signature" && row.last_error_at && Date.now() - new Date(row.last_error_at).getTime() < SILENCE_WINDOW_MINUTES * 60_000;
  // On a socket there is no Request URL to verify and no 401 to notice: the one thing that says inbound works is a
  // worker holding a connection open, which it records every 30 s.
  const socketStale = row.transport === "socket" && (!row.socket_seen_at || Date.now() - new Date(row.socket_seen_at).getTime() > SLOW_AFTER_SECONDS * 1_000);
  return {
    ...base,
    transport: row.transport,
    appToken: { set: row.app_token_box !== null },
    socketSeenAt: iso(row.socket_seen_at),
    revision: Number(row.revision),
    state: row.state === "disconnected" ? "not_connected" : row.state,
    workspace: { id: row.team_id, name: row.team_name },
    bot: { userId: row.bot_user_id, id: row.bot_id },
    botToken: { set: row.bot_token_box !== null },
    signingSecret: { set: row.signing_secret_box !== null },
    connectedBy: (connector[0]?.name as string | undefined) ?? null,
    connectedAt: iso(row.connected_at),
    urlVerifiedAt: iso(row.url_verified_at),
    lastEventAt: iso(row.last_event_at),
    waiting: Number(c.waiting ?? 0),
    held: Number(c.held ?? 0),
    oldestWaitingAt: iso(c.oldest as Date | string | null),
    degraded: {
      slow: Number(c.slow ?? 0) > 0 ? { waiting: Number(c.waiting ?? 0), oldest: iso(c.oldest as Date | string)! } : null,
      // On a socket, silence after posts says only that no worker is connected, which the line below says better.
      noEvents: silent && row.transport !== "socket" ? { posted, since: iso(since)! } : null,
      badSignatureAt: badSignature ? iso(row.last_error_at) : null,
      socketSilentSince: socketStale ? iso(row.socket_seen_at) : null,
    },
    lastError: row.last_error,
  };
}

export async function getSlackConnection(db: Database, actor: StaffUser): Promise<SlackConnectionView> {
  await requireSlackAdmin(db, actor);
  return view(db);
}

export type SlackConnectionInput = {
  expectedRevision: number;
  transport?: SlackTransport;
  botToken: string;
  signingSecret?: string;
  /** Socket Mode's app-level token (`xapp-`, scope `connections:write`); write-only, like the other two. */
  appToken?: string;
  confirmWorkspaceChange?: boolean;
};

// Slack's shapes (spec §4): a bot token starts xoxb-; a signing secret is a hex string. Anything else is refused at
// the door with a sentence, before Slack is asked.
const BOT_TOKEN = /^xoxb-[A-Za-z0-9-]{10,250}$/;
const SIGNING_SECRET = /^[A-Za-z0-9]{16,128}$/;
const APP_TOKEN = /^xapp-[A-Za-z0-9-]{10,250}$/;

/** Exported so the environment import refuses exactly what Settings refuses (lib/slack/environment.ts). */
export function isSlackAppToken(value: string): boolean {
  return APP_TOKEN.test(value);
}

function invalid(message: string): AppError {
  return new AppError("invalid_slack_connection", 400, message);
}

function whoAmIRefusal(outcome: Exclude<WebApiOutcome<SlackIdentity>, { kind: "ok" }>): AppError {
  // A mistyped or cut-short token answers invalid_auth, like a revoked one, so the reason is named only when Slack's
  // code names it (the 22 October walk's wrong token was told it "was revoked").
  if (outcome.kind === "token") {
    const why = outcome.code === "token_revoked" ? ": it was revoked" : outcome.code === "account_inactive" ? ": the app was uninstalled" : "";
    return invalid(`Slack didn't accept this bot token${why}. Copy the Bot User OAuth Token again from OAuth & Permissions.`);
  }
  if (outcome.kind === "refused" && outcome.code === "invalid_response") return invalid("This token isn't a Slack app's bot token. Copy the Bot User OAuth Token (it starts xoxb-) from OAuth & Permissions.");
  return new AppError("slack_unavailable", 503, "Culpeo couldn't check the token with Slack just now. Try again in a minute.");
}

/**
 * Connect, or replace the credentials of, the instance's Slack app. The token is checked with Slack first; a token
 * from another workspace than the connected one needs `confirmWorkspaceChange`, and then the old workspace's thread
 * mappings and queued deliveries are deleted. Reconnecting the same workspace reuses its connection row, so its
 * threads continue.
 */
export async function connectSlack(db: Database, backend: SlackBackend, actor: StaffUser, input: SlackConnectionInput): Promise<SlackConnectionView> {
  await requireSlackAdmin(db, actor);
  if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 0) throw invalid("Supply the revision you last read.");
  const transport: SlackTransport = input.transport ?? "http";
  // Connecting with HTTPS transport on an http:// instance stays allowed, as it was in slice 2: Slack will deliver
  // no event there, but a pasted token still opens and mirrors threads, and the page says so. Socket Mode is what
  // makes anything come back, and it is chosen deliberately rather than switched on by an origin.

  const botToken = input.botToken.trim();
  const signingSecret = input.signingSecret?.trim() || undefined;
  const appToken = input.appToken?.trim() || undefined;
  if (!BOT_TOKEN.test(botToken)) throw invalid("Paste the Bot User OAuth Token from your Slack app's OAuth & Permissions page. It starts xoxb-.");
  if (signingSecret !== undefined && !SIGNING_SECRET.test(signingSecret)) throw invalid("Paste the Signing Secret from your Slack app's Basic Information page, under App Credentials.");
  if (appToken !== undefined && !APP_TOKEN.test(appToken)) throw invalid("Paste an app-level token from your Slack app's Basic Information page, under App-Level Tokens. It starts xapp- and needs the connections:write scope.");
  const identity = await backend.whoAmI(botToken);
  if (identity.kind !== "ok") throw whoAmIRefusal(identity);
  const who = identity.value;
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const live = await requireSlackAdmin(tx, actor);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('codefox-communications-slack-connection'))`);
    const current = await liveConnection(tx, true);
    if ((current ? Number(current.revision) : 0) !== input.expectedRevision) throw new AppError("slack_connection_changed", 409, "The Slack connection changed. Refresh and try again.");
    // Each transport needs its own second credential, and only its own: the signature is what authenticates a
    // request at a Request URL, and the app-level token is what opens a socket.
    const sameWorkspace = current?.team_id === who.teamId;
    if (transport === "http" && !signingSecret && !(sameWorkspace && current?.signing_secret_box)) {
      throw invalid("Paste the Signing Secret too: Culpeo checks every request from Slack with it.");
    }
    if (transport === "socket" && !appToken && !(sameWorkspace && current?.app_token_box)) {
      throw invalid("Paste an app-level token too: Culpeo opens the Socket Mode connection with it.");
    }
    const tokenBox = sealSlackSecret(botToken);
    const secretBox = signingSecret ? sealSlackSecret(signingSecret) : null;
    const appBox = appToken ? sealSlackSecret(appToken) : null;
    if (current && sameWorkspace) {
      // New credentials for the same workspace: the threads, settings and queue carry on. A transport change is
      // one of these, and keeps everything but the socket's own heartbeat.
      await tx.execute(sql`
        update slack_connections set bot_token_box = ${tokenBox}, signing_secret_box = coalesce(${secretBox}, signing_secret_box),
          app_token_box = coalesce(${appBox}, app_token_box), transport = ${transport},
          socket_seen_at = ${transport === "socket" ? sql`socket_seen_at` : sql`null`},
          team_name = ${who.teamName}, bot_user_id = ${who.botUserId}, bot_id = ${who.botId}, state = 'active', last_error = null, last_error_at = null,
          source = 'settings', revision = revision + 1
        where id = ${current.id}`);
      await audit(tx, live.id, "slack_credentials_replaced", { transport, source: "settings", workspace: who.teamId });
      // Unconditionally, unlike the delivery release below: a token can stop working without the row ever leaving
      // `active` (a credential box this server cannot open after a restore is read per call, not recorded here), so
      // replying from Slack can be broken while the connection still reads active. Pasting credentials is the fix
      // for both, and this is where a reply that waited for them re-enters the queue.
      await releaseSlackInbound(tx, current.id);
      if (current.state !== "active") {
        await releaseConnection(tx, current.id);
        await audit(tx, live.id, "slack_connection_restored", { state: "active", code: current.last_error });
      }
      return;
    }
    if (current) {
      if (!input.confirmWorkspaceChange) {
        throw new AppError("slack_workspace_change", 409, `This token belongs to ${who.teamName}, not ${current.team_name}. Existing threads stop mirroring and new threads open in ${who.teamName}.`);
      }
      if (transport === "http" && !signingSecret) throw invalid("A different workspace's app has its own Signing Secret. Paste it too.");
      if (transport === "socket" && !appToken) throw invalid("A different workspace's app has its own app-level token. Paste it too.");
      await disconnectRow(tx, current.id);
      await audit(tx, live.id, "slack_disconnected", { transport: current.transport, source: "settings", workspace: current.team_id, reason: "workspace_change" });
    }
    // A workspace this instance used before keeps its row, so its threads continue; any other workspace's are gone.
    await tx.execute(sql`delete from slack_threads where connection_id in (select id from slack_connections where team_id <> ${who.teamId})`);
    await tx.execute(sql`delete from slack_deliveries where target = 'app' and connection_id in (select id from slack_connections where team_id <> ${who.teamId})`);
    await tx.execute(sql`delete from slack_inbound where connection_id in (select id from slack_connections where team_id <> ${who.teamId})`);
    if (current) {
      // The inboxes' channels belonged to the old workspace: each needs a channel of the new one and a Check.
      await tx.execute(sql`update slack_inbox_settings set channel_state = 'unchecked' where channel_id is not null`);
    }
    const previous = await tx.execute(sql`select id from slack_connections where team_id = ${who.teamId} and state = 'disconnected' order by connected_at desc limit 1`);
    if (previous[0]) {
      await tx.execute(sql`
        update slack_connections set state = 'active', transport = ${transport}, bot_token_box = ${tokenBox}, signing_secret_box = ${secretBox},
          app_token_box = ${appBox}, socket_seen_at = null,
          team_name = ${who.teamName}, bot_user_id = ${who.botUserId}, bot_id = ${who.botId}, source = 'settings', connected_by = ${live.id},
          connected_at = clock_timestamp(), disconnected_at = null, url_verified_at = null, last_event_at = null, last_error = null, last_error_at = null,
          revision = revision + 1
        where id = ${String(previous[0].id)}`);
    } else {
      await tx.execute(sql`
        insert into slack_connections (id, transport, state, team_id, team_name, bot_user_id, bot_id, bot_token_box, signing_secret_box, app_token_box, source, connected_by)
        values (${randomUUID()}, ${transport}, 'active', ${who.teamId}, ${who.teamName}, ${who.botUserId}, ${who.botId}, ${tokenBox}, ${secretBox}, ${appBox}, 'settings', ${live.id})`);
    }
    await audit(tx, live.id, "slack_connected", { transport, source: "settings", workspace: who.teamId });
  });
  return view(db);
}

// Credentials wiped; what was waiting is cancelled (it would go nowhere) and accepted events deleted. The thread
// mappings stay, so a reconnect to the same workspace continues them.
async function disconnectRow(tx: Database, connectionId: string): Promise<void> {
  await tx.execute(sql`
    update slack_connections set state = 'disconnected', bot_token_box = null, signing_secret_box = null, app_token_box = null,
      disconnected_at = clock_timestamp(), revision = revision + 1
    where id = ${connectionId}`);
  await tx.execute(sql`
    update slack_deliveries set state = 'cancelled', last_error = 'disconnected', locked_at = null, locked_by = null
    where connection_id = ${connectionId} and target = 'app' and state in ('pending', 'failed', 'held')`);
  await tx.execute(sql`delete from slack_inbound where connection_id = ${connectionId}`);
}

async function audit(tx: Database, actorId: string | null, action: string, details: Record<string, unknown>): Promise<void> {
  await tx.execute(sql`insert into audit_events (id, actor_user_id, action, details) values (${randomUUID()}, ${actorId}, ${action}, ${JSON.stringify(details)}::jsonb)`);
}

/**
 * `source` is which door the operator came through, and it is required rather than defaulted: it lands in the
 * audit row, and a default would quietly label a third door "settings" the way this row labelled MCP's until
 * when disconnecting became a tool.
 */
export async function disconnectSlack(db: Database, actor: StaffUser, expectedRevision: number, source: "settings" | "mcp"): Promise<SlackConnectionView> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const live = await requireSlackAdmin(tx, actor);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('codefox-communications-slack-connection'))`);
    const current = await liveConnection(tx, true);
    if (!current) throw new AppError("slack_not_connected", 409, "Slack isn't connected.");
    if (Number(current.revision) !== expectedRevision) throw new AppError("slack_connection_changed", 409, "The Slack connection changed. Refresh and try again.");
    await disconnectRow(tx, current.id);
    await audit(tx, live.id, "slack_disconnected", { transport: current.transport, source, workspace: current.team_id });
  });
  return view(db);
}

/** The connected app's bot token, or why there is none to use. Opening a box this server cannot read holds the connection. */
export async function connectionToken(db: Database): Promise<{ connection: ConnectionRow; token: string }> {
  const connection = await liveConnection(db);
  if (!connection) throw new AppError("slack_not_connected", 409, "Connect a Slack app first.");
  if (connection.state === "token_revoked") throw new AppError("slack_token_revoked", 409, "Slack no longer accepts this app's token. Paste a new one first.");
  const token = connection.bot_token_box ? openSlackSecret(connection.bot_token_box) : null;
  if (connection.state === "unreadable" || !token) {
    if (connection.state === "active") await db.transaction(async (tx) => holdConnection(tx as unknown as Database, connection.id, "unreadable", "unreadable"));
    throw new AppError("slack_credentials_unreadable", 409, "This server can't read the stored Slack credentials. Paste them again.");
  }
  return { connection, token };
}

/** The mention picker (spec §4): the workspace's user groups, or `missingScope` when the optional scope was declined. */
/**
 * The people in the connected workspace, for the mention picker.
 *
 * This exists because of what a walk measured: Slack answers `ok` to a mention of a user group
 * that does not exist and notifies nobody, so a pasted group ID fails silently. A person can be listed and chosen,
 * which is the difference between a mention that works and one that looks like it does.
 */
export async function listSlackMembers(db: Database, backend: SlackBackend, actor: StaffUser): Promise<{ members: SlackMember[]; missingScope: boolean }> {
  await requireSlackAdmin(db, actor);
  const { connection, token } = await connectionToken(db);
  const outcome = await backend.listMembers(token);
  if (outcome.kind === "ok") return { members: outcome.value.sort((a, b) => a.name.localeCompare(b.name)), missingScope: false };
  if (outcome.kind === "refused" && (outcome.code === "missing_scope" || outcome.code === "plan_upgrade_required")) return { members: [], missingScope: true };
  if (outcome.kind === "token") {
    await db.transaction(async (tx) => holdConnection(tx as unknown as Database, connection.id, "token_revoked", outcome.code));
    throw new AppError("slack_token_revoked", 409, "Slack no longer accepts this app's token. Paste a new one first.");
  }
  throw new AppError("slack_unavailable", 503, "Culpeo couldn't reach Slack just now. Try again in a minute.");
}

export async function listSlackUserGroups(db: Database, backend: SlackBackend, actor: StaffUser): Promise<{ groups: SlackUserGroup[]; missingScope: boolean }> {
  await requireSlackAdmin(db, actor);
  const { connection, token } = await connectionToken(db);
  const outcome = await backend.listUserGroups(token);
  if (outcome.kind === "ok") return { groups: outcome.value.sort((a, b) => a.name.localeCompare(b.name)), missingScope: false };
  if (outcome.kind === "refused" && (outcome.code === "missing_scope" || outcome.code === "plan_upgrade_required")) return { groups: [], missingScope: true };
  if (outcome.kind === "token") {
    await db.transaction(async (tx) => holdConnection(tx as unknown as Database, connection.id, "token_revoked", outcome.code));
    throw new AppError("slack_token_revoked", 409, "Slack no longer accepts this app's token. Paste a new one first.");
  }
  throw new AppError("slack_unavailable", 503, "Culpeo couldn't reach Slack just now. Try again in a minute.");
}
