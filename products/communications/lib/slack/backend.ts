import type { SlackMessage } from "./block-kit";

// The SlackBackend port (spec §5.1): the only code that talks to Slack sits behind it. Everything above it (plans,
// deliveries, settings, layouts, audit) is backend-agnostic, so a managed backend can implement the same port later.
// Slice 1 needed the incoming webhook; slice 2 adds the Web API calls a thread needs (whoAmI, post, update, delete,
// joinChannel, listUserGroups). Slice 3 adds userProfile, which is how a thread reply's author becomes a Culpeo
// account; slice 4 adds respond, the one call that answers a person rather than a channel.

/**
 * What a webhook post came to, as the outbox acts on it:
 * - `sent`: Slack accepted it.
 * - `rate_limited`: 429; try again after Slack's Retry-After, without spending an attempt.
 * - `retry`: a 5xx, a network failure or a timeout (`ambiguous`: Slack may have posted it); back off and resend.
 * - `rejected`: the webhook itself is gone (removed, revoked, channel archived); hold the inbox until a new URL.
 * - `refused`: Slack refused this payload; resending it cannot help.
 * Codes only, never Slack's body or the URL.
 */
export type WebhookOutcome =
  | { kind: "sent" }
  | { kind: "rate_limited"; retryAfterMs: number }
  | { kind: "retry"; code: string }
  | { kind: "rejected"; code: string }
  | { kind: "refused"; code: string };

/**
 * What a Web API call came to. Slack answers most failures with HTTP 200 and `{ ok: false, error }`; the direct
 * backend sorts the error into what Culpeo does about it:
 * - `token`: the bot token no longer works (revoked, the app uninstalled, a scope removed); hold everything.
 * - `channel`: this channel no longer takes the app's posts (archived, deleted, the app removed); hold the inbox.
 * - `refused`: this one request can never succeed (a message deleted, a payload Slack rejects).
 * - `retry` and `rate_limited` as for a webhook. `ambiguous` is a timeout: Slack may have done it.
 * Codes only: Slack's error string when it is shaped like one, otherwise `http_<status>`.
 */
export type WebApiOutcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "rate_limited"; retryAfterMs: number }
  | { kind: "retry"; code: string }
  | { kind: "token"; code: string }
  | { kind: "channel"; code: string }
  | { kind: "refused"; code: string };

/** auth.test for a bot token: the workspace and the bot it belongs to. */
export type SlackIdentity = { teamId: string; teamName: string; botUserId: string; botId: string };

export type SlackPost = { channel: string; threadTs?: string | null; broadcast?: boolean; message: SlackMessage };

export type SlackUserGroup = { id: string; name: string; handle: string };
/** A person in the workspace, for the mention picker: enough to show them and to mention them, nothing else. */
export type SlackMember = { id: string; name: string; handle: string };

/**
 * users.info for a thread reply's author (slice 3). `email` is the only field the relay decides on, and it needs
 * the optional-at-install `users:read.email` scope; without it Slack omits the field rather than failing, so a null
 * email and a refused call are different answers and are kept different.
 *
 * `teamId` is the author's own workspace, which is not the envelope's: a Slack Connect member of another
 * organisation can write in a shared channel, and must not be relayed to a visitor.
 */
export type SlackUserProfile = {
  id: string;
  email: string | null;
  name: string | null;
  teamId: string | null;
  isBot: boolean;
  deleted: boolean;
};

export interface SlackBackend {
  postWebhook(url: string, message: SlackMessage): Promise<WebhookOutcome>;
  whoAmI(token: string): Promise<WebApiOutcome<SlackIdentity>>;
  post(token: string, post: SlackPost): Promise<WebApiOutcome<{ ts: string }>>;
  update(token: string, input: { channel: string; ts: string; message: SlackMessage }): Promise<WebApiOutcome<{ ts: string }>>;
  delete(token: string, input: { channel: string; ts: string }): Promise<WebApiOutcome<true>>;
  /** conversations.join; a private channel answers `channel` with `method_not_supported_for_channel_type`. */
  joinChannel(token: string, channel: string): Promise<WebApiOutcome<{ name: string | null }>>;
  /** usergroups.list; `refused` with `missing_scope` when the optional scope was declined at install. */
  listUserGroups(token: string): Promise<WebApiOutcome<SlackUserGroup[]>>;
  listMembers(token: string): Promise<WebApiOutcome<SlackMember[]>>;
  /** users.info for one member, to resolve a thread reply's author (spec §5.4). Cached by the caller, not here. */
  userProfile(token: string, userId: string): Promise<WebApiOutcome<SlackUserProfile>>;
  /**
   * An answer to one click, through the `response_url` the payload carried: ephemeral, so only the person who
   * clicked reads it (Appendix A §4). It takes no token — the URL is the capability — and it expires, which is why
   * nothing retries it: a refusal nobody can be told about is better dropped than queued for a dead URL.
   */
  respond(responseUrl: string, message: { text: string }): Promise<WebhookOutcome>;
  /**
   * apps.connections.open for Socket Mode (slice 6): a one-use `wss://` URL, opened with the **app-level** token
   * (`xapp-`, scope `connections:write`) and not the bot token. Appendix A §3; the token travels in the
   * Authorization header like every other call.
   */
  openSocket(appToken: string): Promise<WebApiOutcome<{ url: string }>>;
}
