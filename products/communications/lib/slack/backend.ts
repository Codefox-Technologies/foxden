import type { SlackMessage } from "./block-kit";

// The SlackBackend port (spec §5.1): the only code that talks to Slack sits behind it. Everything above it (plans,
// deliveries, settings, layouts, audit) is backend-agnostic, so a managed backend can implement the same port later.

/**
 * What a Web API call came to. Slack answers most failures with HTTP 200 and `{ ok: false, error }`.
 * - `token`: the bot token no longer works; hold everything.
 * - `channel`: this channel no longer takes the app's posts; hold the inbox.
 * - `refused`: this one request can never succeed.
 * - `rate_limited`: try again after Slack's Retry-After, without spending an attempt.
 * - `retry`: a 5xx, a network failure or a timeout (`ambiguous`: Slack may have done it); back off and resend.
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

type SlackPost = { channel: string; threadTs?: string | null; broadcast?: boolean; message: SlackMessage };

/**
 * `email` needs the optional `users:read.email` scope; without it Slack omits the field rather than failing, so a
 * null email and a refused call are different answers.
 * `teamId` is the author's own workspace, not the envelope's: a Slack Connect member of another organisation can
 * write in a shared channel and must not be relayed to a visitor.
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
  whoAmI(token: string): Promise<WebApiOutcome<SlackIdentity>>;
  post(token: string, post: SlackPost): Promise<WebApiOutcome<{ ts: string }>>;
  update(token: string, input: { channel: string; ts: string; message: SlackMessage }): Promise<WebApiOutcome<{ ts: string }>>;
  delete(token: string, input: { channel: string; ts: string }): Promise<WebApiOutcome<true>>;
  /** conversations.join; a private channel answers `channel` with `method_not_supported_for_channel_type`. */
  joinChannel(token: string, channel: string): Promise<WebApiOutcome<{ name: string | null }>>;
  /** users.info for one member, to resolve a thread reply's author (spec §5.4). Cached by the caller, not here. */
  userProfile(token: string, userId: string): Promise<WebApiOutcome<SlackUserProfile>>;
  /** The URL is the capability, so it takes no token; it expires, so nothing retries it. */
  respond(responseUrl: string, message: { text: string }): Promise<void>;
  /** A one-use `wss://` URL, opened with the app-level token (`xapp-`, scope `connections:write`), not the bot token. */
  openSocket(appToken: string): Promise<WebApiOutcome<{ url: string }>>;
}
