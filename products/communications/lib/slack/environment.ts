import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import type { SlackBackend } from "./backend";
import { isSlackAppToken, liveConnection } from "./connection";
import { releaseConnection, releaseSlackInbound } from "./outbox";
import { sealSlackSecret, slackEnvFingerprint } from "./secrets";

// Slack connected at install (spec §12 item 7): `foxden init` can ask for a bot token, a signing secret and — for a
// box Slack cannot reach — an app-level token, and the worker imports them at boot so a fresh box comes up already
// connected, with no Settings visit.
//
// The whole design is in one rule: the environment is applied **once**, identified by a fingerprint of its own
// values (lib/slack/secrets.ts). So —
//
//   - an unchanged environment never overrides what an administrator later did in Settings;
//   - a changed environment is applied at the next start, and audited as a credentials replacement;
//   - a disconnect is not undone by a restart, because the fingerprint stays on the disconnected row;
//   - a restore to a new box re-imports, because APP_SECRET keyed the fingerprint and the old boxes cannot be
//     opened anyway — which is exactly the hand-over §12 describes.
//
// It runs in the worker rather than the web process: that is where the Slack backend and its one network call
// already live, and the worker starts on every deploy.

/** The credentials an environment carries, or null when it carries none. */
// A plain record rather than NodeJS.ProcessEnv: the only thing read here is three keys, and a test
// supplying exactly those should not have to shape a whole process environment.
export function slackEnvironment(env: Record<string, string | undefined> = process.env): { botToken: string; signingSecret: string; appToken?: string } | null {
  const botToken = env.SLACK_BOT_TOKEN?.trim();
  const signingSecret = env.SLACK_SIGNING_SECRET?.trim();
  // Both or neither. A bot token with no signing secret would connect an instance that can post and can never be
  // written to, which is worse than not connecting: nothing would say why replies do not arrive.
  if (!botToken || !signingSecret) return null;
  // The app-level token is independently optional: an HTTPS install has no use for one, and most installs leave it
  // blank. With it, a box that Slack cannot reach arrives with the credential Socket Mode needs already stored.
  const appToken = env.SLACK_APP_TOKEN?.trim();
  return appToken ? { botToken, signingSecret, appToken } : { botToken, signingSecret };
}

export type SlackEnvironmentOutcome =
  /** No credentials in the environment: the ordinary case. */
  | "none"
  /** These exact values have been applied before — including before a disconnect. Settings keeps what it has. */
  | "unchanged"
  | "imported"
  | "replaced"
  /** Another workspace is connected; swapping it would delete that workspace's threads, so it is left alone. */
  | "other_workspace"
  /** Slack refused the token. Recorded, and not retried until the environment changes. */
  | "refused"
  /** Culpeo could not reach Slack: nothing is recorded, so the next start tries again. */
  | "unavailable";

async function audit(tx: Database, action: string, details: Record<string, unknown>): Promise<void> {
  await tx.execute(sql`insert into audit_events (id, actor_user_id, action, details) values (${randomUUID()}, null, ${action}, ${JSON.stringify(details)}::jsonb)`);
}

/**
 * A seeded credential that cannot work.
 *
 * With a connection to protect, the refusal is recorded against it with the fingerprint, so an operator sees in
 * Settings why the environment did not take and it is not re-reported at every start.
 *
 * With no connection there is nowhere to keep that — `slack_connections` cannot hold a row for a workspace Slack
 * would not name — so the refusal is only returned, and the worker logs it at every boot. That is the right place
 * for a boot problem, and a value that starts working (a scope added, an app reinstalled, a typo fixed) then
 * connects on the next start without anybody having to clear anything.
 */
async function recordRefusal(db: Database, fingerprint: string, code: string): Promise<void> {
  const current = await liveConnection(db);
  if (!current) return;
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await audit(tx, "slack_environment_refused", { source: "environment", code, workspace: current.team_id });
    await tx.execute(sql`update slack_connections set env_fingerprint = ${fingerprint} where id = ${current.id}`);
  });
}

/**
 * Import the environment's Slack credentials if they have not been imported before. Returns what it did, for the
 * worker's log; it never throws, because a boot must not fail over a connector.
 */
export async function importSlackEnvironment(
  db: Database,
  backend: SlackBackend,
  env: Record<string, string | undefined> = process.env,
): Promise<SlackEnvironmentOutcome> {
  const credentials = slackEnvironment(env);
  if (!credentials) return "none";
  // Every value the environment carries is in the fingerprint, or adding an app token to an instance that already
  // imported would read as "unchanged" and be ignored for good. The two-value shape is kept exactly when there is
  // no app token, so an install that imported before this key existed is not re-imported by the upgrade — which
  // would overwrite whatever Settings has done since.
  const fingerprint = slackEnvFingerprint(
    credentials.appToken
      ? [credentials.botToken, credentials.signingSecret, credentials.appToken]
      : [credentials.botToken, credentials.signingSecret],
  );
  // The cheap check first, outside the lock and before Slack is asked: the common case is a restart with the same
  // environment, and that should cost one indexed read.
  const seen = await db.execute(sql`select 1 from slack_connections where env_fingerprint = ${fingerprint} limit 1`);
  if (seen.length) return "unchanged";
  // An app-level token Settings would refuse is refused here identically, before Slack is asked about anything: a
  // seeded value that cannot work should be reported, not stored.
  if (credentials.appToken && !isSlackAppToken(credentials.appToken)) {
    await recordRefusal(db, fingerprint, "invalid_app_token");
    return "refused";
  }
  // Who the token belongs to, before anything is stored — the same check Settings makes.
  const identity = await backend.whoAmI(credentials.botToken);
  if (identity.kind !== "ok") {
    if (identity.kind !== "token" && identity.kind !== "refused") return "unavailable";
    await recordRefusal(db, fingerprint, identity.code);
    return "refused";
  }
  const who = identity.value;
  const tokenBox = sealSlackSecret(credentials.botToken);
  const secretBox = sealSlackSecret(credentials.signingSecret);
  const appBox = credentials.appToken ? sealSlackSecret(credentials.appToken) : null;
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    // The same lock Settings takes, so a boot and an administrator pressing Connect cannot interleave.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('codefox-communications-slack-connection'))`);
    const again = await tx.execute(sql`select 1 from slack_connections where env_fingerprint = ${fingerprint} limit 1`);
    // Two workers booting together: the second finds the first's work and does nothing.
    if (again.length) return "unchanged";
    const current = await liveConnection(tx, true);
    if (current && current.team_id !== who.teamId) {
      // Changing workspace deletes thread mappings and queued posts (Settings asks before it does that). A boot
      // has nobody to ask, so it leaves the connected workspace alone and says so where an operator will see it.
      await audit(tx, "slack_environment_ignored", { source: "environment", reason: "other_workspace", workspace: who.teamId, connected: current.team_id });
      await tx.execute(sql`update slack_connections set env_fingerprint = ${fingerprint} where id = ${current.id}`);
      return "other_workspace";
    }
    if (current) {
      // The app token is set when the environment names one and left alone when it does not: an operator who
      // removed the key has not asked for a token Settings may have pasted to be deleted, and a connection that is
      // already on Socket Mode would otherwise stop working at a restart with nothing saying why. Settings is
      // where a credential is removed. `transport` is deliberately untouched here — see the note below.
      await tx.execute(sql`
        update slack_connections set bot_token_box = ${tokenBox}, signing_secret_box = ${secretBox},
          app_token_box = coalesce(${appBox}, app_token_box),
          team_name = ${who.teamName}, bot_user_id = ${who.botUserId}, bot_id = ${who.botId}, state = 'active',
          last_error = null, last_error_at = null, source = 'environment', env_fingerprint = ${fingerprint}, revision = revision + 1
        where id = ${current.id}`);
      await audit(tx, "slack_credentials_replaced", { transport: current.transport, source: "environment", workspace: who.teamId });
      if (current.state !== "active") {
        await releaseConnection(tx, current.id);
        await releaseSlackInbound(tx, current.id);
        await audit(tx, "slack_connection_restored", { state: "active", code: current.last_error });
      }
      return "replaced";
    }
    // A workspace this instance used before keeps its row, so its threads continue — as a Settings connect does.
    const previous = await tx.execute(sql`
      select id from slack_connections where team_id = ${who.teamId} and state = 'disconnected' order by connected_at desc limit 1`);
    //
    // `transport` is 'http' whether or not an app token came with the credentials, and that is a decision rather
    // than an omission: inferring Socket Mode from the presence of a credential is the same kind of default as
    // inferring it from an http:// origin, which was reverted today for surprising people. The token is seeded so
    // that choosing Socket Mode in Settings is one switch and no paste; the switch stays a human's.
    if (previous[0]) {
      await tx.execute(sql`
        update slack_connections set state = 'active', transport = 'http', bot_token_box = ${tokenBox}, signing_secret_box = ${secretBox},
          app_token_box = ${appBox},
          team_name = ${who.teamName}, bot_user_id = ${who.botUserId}, bot_id = ${who.botId}, source = 'environment', env_fingerprint = ${fingerprint},
          connected_at = clock_timestamp(), disconnected_at = null, url_verified_at = null, last_event_at = null, socket_seen_at = null,
          last_error = null, last_error_at = null, revision = revision + 1
        where id = ${String(previous[0].id)}`);
    } else {
      await tx.execute(sql`
        insert into slack_connections (id, transport, state, team_id, team_name, bot_user_id, bot_id, bot_token_box, signing_secret_box, app_token_box, source, env_fingerprint)
        values (${randomUUID()}, 'http', 'active', ${who.teamId}, ${who.teamName}, ${who.botUserId}, ${who.botId}, ${tokenBox}, ${secretBox}, ${appBox}, 'environment', ${fingerprint})`);
    }
    // No actor: nobody pressed anything. The audit row says where the credentials came from instead.
    await audit(tx, "slack_connected", { transport: "http", source: "environment", workspace: who.teamId });
    return "imported";
  });
}

/** What the worker logs at boot: a code and the workspace, never a credential. */
export function slackEnvironmentLog(outcome: SlackEnvironmentOutcome): string | null {
  if (outcome === "none" || outcome === "unchanged") return null;
  return `slack_environment_${outcome} base_url=${new URL(config().BASE_URL).host}`;
}
