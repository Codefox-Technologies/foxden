/**
 * Slack's Web API, once: the call, the error taxonomy and the methods the
 * products need (post, update, unfurl a link, look a person up by email).
 * A request Slack sends a product is checked by `./slack-signature.ts`.
 *
 * Dependency-free on purpose (global `fetch`/`AbortSignal` only), so Pulse's
 * `shared-dist` build can compile it and a plain-Node worker can import it.
 * It holds no token and no table: every call takes the bot token as an
 * argument, so storage stays with the product.
 *
 * The taxonomy is Culpeo's, pinned from Slack's method pages.
 * Every failure becomes one `SlackOutcome`, and nothing here throws on a
 * Slack answer: the caller decides what a `token` or a `channel` outcome means
 * for it. Slack's body is read for the fields the caller picks and is never
 * logged, stored or echoed. The token travels in one header, so nothing that
 * logs a request line sees it, and redirects are never followed.
 */

/** Slack's Web API origin. Every call goes here, so the bot token can only reach Slack. */
export const SLACK_API = "https://slack.com";

const TIMEOUT_MS = 10_000;
/** Slack sends Retry-After with every 429; a missing or unreadable one waits this long rather than hammering. */
const DEFAULT_RETRY_AFTER_MS = 30_000;
const CODE = /^[a-z][a-z0-9_]{1,40}$/;

/**
 * The bot token itself no longer works. `missing_scope` is here because the
 * scopes a bot needs are not optional: an app reinstalled without `chat:write`
 * can post nothing, so everything holds until a working token is pasted.
 */
export const SLACK_TOKEN_CODES: ReadonlySet<string> = new Set([
  "invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired", "missing_scope",
  "not_allowed_token_type", "org_login_required", "ekm_access_denied", "team_access_not_granted",
]);

/**
 * This channel no longer takes the app's posts: archived or deleted, the app
 * not a member (removed, or a private channel it was never invited to), or a
 * workspace rule that stops apps posting there.
 */
export const SLACK_CHANNEL_CODES: ReadonlySet<string> = new Set([
  "channel_not_found", "not_in_channel", "no_permission", "is_archived", "is_inactive", "restricted_action",
  "restricted_action_read_only_channel", "restricted_action_thread_only_channel",
  "restricted_action_non_threadable_channel", "restricted_action_thread_locked",
  "method_not_supported_for_channel_type", "app_cannot_join_channel", "channel_is_limited_access",
]);

/**
 * Slack's own transient failures, answered with a 200 and `ok: false`.
 * `rate_limited` ("Application has posted too many messages") comes without a
 * Retry-After, so it backs off like any other.
 */
export const SLACK_RETRY_CODES: ReadonlySet<string> = new Set([
  "internal_error", "fatal_error", "service_unavailable", "request_timeout", "ratelimited", "rate_limited",
]);

/**
 * Errors Slack documents as "some aspect of the operation succeeded before the
 * error was raised": a write that ends in one of these may have landed, so
 * "try again" could do it twice.
 */
export const SLACK_MAYBE_DONE_CODES: ReadonlySet<string> = new Set(["internal_error", "fatal_error", "service_unavailable"]);

/** What a Web API call came to. `code` is Slack's own, or `http_<status>` / `network` / `ambiguous` / `invalid_response`. */
export type SlackOutcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "rate_limited"; retryAfterMs: number }
  /** The bot token is dead or lacks a scope it needs. `needed` is Slack's scope list when it named one. */
  | { kind: "token"; code: string; needed?: string }
  /** This channel does not take the app's posts. */
  | { kind: "channel"; code: string }
  /** Try again later. `ambiguous` (a timeout) and the maybe-done codes may already have taken effect. */
  | { kind: "retry"; code: string }
  /** Slack refused this one request; retrying it unchanged will not help. */
  | { kind: "refused"; code: string; needed?: string };

type Failure = Exclude<SlackOutcome<never>, { kind: "ok" } | { kind: "rate_limited" }>;

/** Sorts a Web API error code into what a product does about it. */
export function classifySlackError(code: string, needed?: string): Failure {
  if (SLACK_TOKEN_CODES.has(code)) return needed ? { kind: "token", code, needed } : { kind: "token", code };
  if (SLACK_CHANNEL_CODES.has(code)) return { kind: "channel", code };
  if (SLACK_RETRY_CODES.has(code)) return { kind: "retry", code };
  return needed ? { kind: "refused", code, needed } : { kind: "refused", code };
}

/** A write that may have landed: a timeout, or Slack's "partly succeeded" errors. */
export function slackMaybeDone(outcome: SlackOutcome<unknown>): boolean {
  return outcome.kind === "retry" && (outcome.code === "ambiguous" || SLACK_MAYBE_DONE_CODES.has(outcome.code) || /^http_5\d\d$/.test(outcome.code));
}

function retryAfterMs(header: string | null): number {
  if (!header?.trim()) return DEFAULT_RETRY_AFTER_MS;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 3_600) * 1_000 : DEFAULT_RETRY_AFTER_MS;
}

/**
 * A Web API answer: HTTP 429 with Retry-After, a 5xx, or a 200 whose JSON says
 * ok or names an error. `pick` returns the value the caller wants from an ok
 * body, or null when the body is not shaped as expected.
 */
export async function classifySlackResponse<T>(
  response: Response,
  pick: (body: Record<string, unknown>) => T | null,
): Promise<SlackOutcome<T>> {
  if (response.status === 429) return { kind: "rate_limited", retryAfterMs: retryAfterMs(response.headers.get("retry-after")) };
  if (response.status >= 500) return { kind: "retry", code: `http_${response.status}` };
  let body: Record<string, unknown>;
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    return response.status === 200 ? { kind: "retry", code: "invalid_response" } : { kind: "refused", code: `http_${response.status}` };
  }
  if (body?.ok === true) {
    const value = pick(body);
    return value === null ? { kind: "refused", code: "invalid_response" } : { kind: "ok", value };
  }
  const error = typeof body?.error === "string" && CODE.test(body.error) ? body.error : `http_${response.status}`;
  // Repeated only when it looks like a list of scopes, as the code is.
  const needed = typeof body?.needed === "string" && /^[a-z0-9:._,-]{1,200}$/.test(body.needed) ? body.needed : undefined;
  return classifySlackError(error, needed);
}

export interface SlackCallOptions {
  token: string;
  method: string;
  /** Parameters. `undefined` and `null` are dropped. */
  params?: Record<string, unknown>;
  /** `json` (default) is a JSON body, `form` is urlencoded (users.lookupByEmail refuses JSON), `query` is a GET. */
  encoding?: "json" | "form" | "query";
  /** Defaults to https://slack.com; a test or a Slack-compatible server names its own. */
  origin?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** One Web API call, sorted into an outcome. Never throws. */
export async function slackCall<T>(
  options: SlackCallOptions,
  pick: (body: Record<string, unknown>) => T | null,
): Promise<SlackOutcome<T>> {
  const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const encoding = options.encoding ?? "json";
  const defined = Object.entries(options.params ?? {}).filter(([, v]) => v !== undefined && v !== null);
  const origin = (options.origin ?? SLACK_API).replace(/\/+$/, "");
  const query = new URLSearchParams(defined.map(([k, v]) => [k, String(v)])).toString();
  let response: Response;
  try {
    response = await doFetch(`${origin}/api/${options.method}${encoding === "query" && query ? `?${query}` : ""}`, {
      method: encoding === "query" ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${options.token}`,
        ...(encoding === "json" ? { "content-type": "application/json; charset=utf-8" } : {}),
        ...(encoding === "form" ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      body: encoding === "json" ? JSON.stringify(Object.fromEntries(defined)) : encoding === "form" ? query : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
    });
  } catch (error) {
    // The cause is not kept: a fetch error can carry the URL.
    const name = error instanceof Error ? error.name : "";
    return { kind: "retry", code: name === "TimeoutError" || name === "AbortError" ? "ambiguous" : "network" };
  }
  if (response.status >= 300 && response.status < 400) return { kind: "refused", code: `http_${response.status}` };
  return classifySlackResponse(response, pick);
}

const ts = (body: Record<string, unknown>): { ts: string } | null =>
  typeof body.ts === "string" && /^[0-9]{1,12}\.[0-9]{1,8}$/.test(body.ts) ? { ts: body.ts } : null;

type Base = Pick<SlackCallOptions, "token" | "origin" | "timeoutMs" | "fetch">;

export interface SlackMessageBody {
  text?: string;
  blocks?: unknown[];
  [extra: string]: unknown;
}

/**
 * chat.postMessage. Links and media are never unfurled: Slack never fetches a URL a visitor typed.
 *
 * An ok answer without a usable `ts` is `refused: invalid_response` by default, so a caller that stores the ts
 * never keeps a blank one. A caller that only needs to know the post landed passes `tsOptional`: for it, `ok`
 * is the whole answer, and refusing would retry (and so repeat) a post that already went out.
 */
export function postSlackMessage(
  base: Base & { channel: string; message: SlackMessageBody; threadTs?: string; broadcast?: boolean; tsOptional?: boolean },
): Promise<SlackOutcome<{ ts: string }>> {
  return slackCall(
    {
      ...base,
      method: "chat.postMessage",
      params: {
        channel: base.channel,
        ...(base.threadTs ? { thread_ts: base.threadTs } : {}),
        ...(base.threadTs && base.broadcast ? { reply_broadcast: true } : {}),
        ...base.message,
        unfurl_links: false,
        unfurl_media: false,
      },
    },
    base.tsOptional ? (body) => ts(body) ?? { ts: "" } : ts,
  );
}

/** chat.update. */
export function updateSlackMessage(
  base: Base & { channel: string; ts: string; message: SlackMessageBody },
): Promise<SlackOutcome<{ ts: string }>> {
  return slackCall(
    { ...base, method: "chat.update", params: { channel: base.channel, ts: base.ts, text: base.message.text, blocks: base.message.blocks } },
    ts,
  );
}

/** One link's card for chat.unfurl: Block Kit blocks (a legacy attachment's fields are not offered). */
export interface SlackUnfurl {
  blocks: unknown[];
}

/**
 * chat.unfurl: the cards for links Slack named in a `link_shared` event (scopes `links:read` to hear the
 * event, `links:write` to answer it). Slack asks for `channel` and `ts`, or `unfurl_id` and `source` (a link
 * still in the composer has no message yet); this sends the pair the event gave, the second when it has both.
 * `unfurls` is keyed by each URL exactly as the event spelled it. Form-encoded, with the map as a JSON string,
 * as Slack's own clients send it. Replacing an unfurl with the same card is harmless, so a retry cannot double it.
 */
export function unfurlSlackLinks(
  base: Base & { unfurls: Readonly<Record<string, SlackUnfurl>> } & ({ unfurlId: string; source: string } | { channel: string; ts: string }),
): Promise<SlackOutcome<true>> {
  const where = "unfurlId" in base ? { unfurl_id: base.unfurlId, source: base.source } : { channel: base.channel, ts: base.ts };
  return slackCall(
    { token: base.token, origin: base.origin, timeoutMs: base.timeoutMs, fetch: base.fetch, method: "chat.unfurl", params: { ...where, unfurls: JSON.stringify(base.unfurls) }, encoding: "form" },
    () => true,
  );
}

/**
 * users.lookupByEmail, form-encoded (it answers a JSON body with
 * invalid_arguments). `users_not_found` is the expected miss, so it comes back
 * as `{ kind: "ok", value: null }`: nobody by that email is an answer.
 */
export async function lookupSlackUserByEmail(base: Base & { email: string }): Promise<SlackOutcome<string | null>> {
  const outcome = await slackCall<{ id: string }>(
    { ...base, method: "users.lookupByEmail", params: { email: base.email }, encoding: "form" },
    (body) => {
      const id = (body.user as { id?: unknown } | undefined)?.id;
      return typeof id === "string" && id ? { id } : null;
    },
  );
  if (outcome.kind === "ok") return { kind: "ok", value: outcome.value.id };
  if (outcome.kind === "refused" && outcome.code === "users_not_found") return { kind: "ok", value: null };
  return outcome;
}
