/**
 * Fennec's Slack client: the five Web API calls the outbound agents need, as
 * plain fetch. No SDK, for the reason Pulse gives in its own slack.service.ts:
 * the dependency would be larger than this file.
 *
 * Every refusal is a `SlackError` whose message is a sentence a person can act
 * on ("invite the bot with /invite"), never Slack's raw payload. The token goes
 * out in one header and nowhere else: no message here is built from a value a
 * request carried, so it cannot reach an error, a log line or a result.
 */

import { slackCall, slackMaybeDone } from "@codefox/shared/integrations/slack";

/** A refusal from Slack, or Slack not answering, in words for a person. `code` is Slack's own. */
export class SlackError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SlackError";
  }
}

/** The fields of a Slack message this product reads. */
export interface SlackMessage {
  ts: string;
  text?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  username?: string;
  bot_profile?: { name?: string };
  thread_ts?: string;
  reply_count?: number;
}

export interface SlackUser {
  name: string;
  isBot: boolean;
}

export interface SlackClient {
  /** One page of a channel, newest first. `oldest`/`latest` are Slack timestamps. */
  history(input: {
    channel: string;
    oldest?: string;
    latest?: string;
    /** Count a post at exactly `oldest` or `latest`: with both set to one ts, that one post. */
    inclusive?: boolean;
    cursor?: string | null;
    limit?: number;
  }): Promise<{ messages: SlackMessage[]; nextCursor: string | null }>;
  /** One page of a thread, oldest first, as Slack gives it: the message that started it, then its replies. */
  replies(input: {
    channel: string;
    ts: string;
    cursor?: string | null;
    limit?: number;
  }): Promise<{ messages: SlackMessage[]; nextCursor: string | null }>;
  /** Post as the bot, links and media never unfurled. */
  postMessage(input: { channel: string; text: string }): Promise<{ ts: string }>;
  permalink(input: { channel: string; ts: string }): Promise<string>;
  /** A person's or a bot user's display name. */
  user(id: string): Promise<SlackUser>;
}

const TIMEOUT_MS = 10_000;

/**
 * A post that timed out or lost its connection may still have reached the
 * channel, so "try again" would post it twice.
 */
export const POST_UNCONFIRMED = "Slack did not confirm the post: check the channel before sending it again.";

const TOKEN_REFUSED =
  "Slack refused the bot token in SLACK_BOT_TOKEN: it is wrong, was revoked, or its app was removed from the workspace. A manager sets a new one.";

/** Slack's error codes, as what to do about them. Anything else is named by its code. */
const SENTENCES: Record<string, string> = {
  not_in_channel: "The Slack bot is not in the channel: invite it there with /invite and the bot's name.",
  channel_not_found:
    "Slack does not know the channel in OUTBOUND_SLACK_CHANNEL, or the bot cannot see it: check the channel id (C…) and invite the bot.",
  is_archived: "The channel in OUTBOUND_SLACK_CHANNEL is archived in Slack: unarchive it or name another one.",
  invalid_auth: TOKEN_REFUSED,
  not_authed: TOKEN_REFUSED,
  token_revoked: TOKEN_REFUSED,
  token_expired: TOKEN_REFUSED,
  account_inactive: TOKEN_REFUSED,
  ratelimited: "Slack is rate limiting the bot: try again in a minute.",
  restricted_action: "The Slack workspace does not let the bot post in that channel.",
  msg_too_long: "The message is too long for Slack.",
  thread_not_found: "Slack could not find that message; it may have been deleted.",
  message_not_found: "Slack could not find that message; it may have been deleted.",
  user_not_found: "Slack does not know that user.",
};

/** The sentence for one of Slack's `ok: false` answers. */
function slackErrorSentence(code: string, needed?: string): string {
  if (code === "missing_scope") {
    return `The Slack app is missing a scope it needs${needed ? ` (${needed})` : ""}: add it under OAuth & Permissions and reinstall the app.`;
  }
  return SENTENCES[code] ?? `Slack refused the request (${code}).`;
}

/** Slack user id to name, for the life of the process. Names only, nothing else about a person. */
const users = new Map<string, SlackUser>();
/** A permalink never changes, so each is asked for once. */
const permalinks = new Map<string, string>();

/** The one fetch call this client makes; tests hand in their own Slack. */
export type SlackFetch = (url: string, init: RequestInit) => Promise<Response>;

export function slackClient(options: { token: string; origin?: string; fetch?: SlackFetch }): SlackClient {
  const origin = (options.origin ?? "https://slack.com").replace(/\/+$/, "");
  // Looked up at call time, so a test that swaps the global fetch reaches it.
  const doFetch: SlackFetch = options.fetch ?? ((url, init) => fetch(url, init));

  async function call(
    method: string,
    params: Record<string, string | number | boolean | undefined | null>,
    post = false,
  ): Promise<Record<string, unknown>> {
    // Reads are GETs: Slack takes a JSON body only on its write methods.
    const out = await slackCall(
      { token: options.token, method, params, encoding: post ? "json" : "query", origin, timeoutMs: TIMEOUT_MS, fetch: (url, init) => doFetch(String(url), init ?? {}) },
      (body): Record<string, unknown> => body,
    );
    if (out.kind === "ok") return out.value;
    if (out.kind === "rate_limited") throw new SlackError("ratelimited", slackErrorSentence("ratelimited"));
    // A post that may have landed (a timeout, an edge's 5xx page, something that is not Slack's API, or an
    // error Slack says part-succeeded) is as unknown as a lost connection: "try again" could post it twice.
    const notSlack = out.code === "invalid_response" || (out.kind === "refused" && /^http_[^2]/.test(out.code));
    if (post && (slackMaybeDone(out) || notSlack || out.code === "network")) {
      throw new SlackError(out.code === "ambiguous" ? "timeout" : out.code === "network" ? "unreachable" : "unconfirmed", POST_UNCONFIRMED);
    }
    // The cause is not repeated: a fetch error can carry the URL and whatever the platform put beside it.
    if (out.code === "ambiguous") throw new SlackError("timeout", "Slack did not answer in time: try again.");
    if (out.code === "network") throw new SlackError("unreachable", "Slack could not be reached: try again in a moment.");
    // Slack said ok: false with an error that is not a code at all.
    if (out.kind === "refused" && out.code === "http_200") throw new SlackError("unknown_error", slackErrorSentence("unknown_error"));
    if (notSlack || out.code.startsWith("http_")) {
      const status = out.code.startsWith("http_") ? out.code.slice(5) : "200";
      throw new SlackError("bad_response", `Slack answered HTTP ${status} with something that is not its API: check SLACK_API_ORIGIN.`);
    }
    throw new SlackError(out.code, slackErrorSentence(out.code, "needed" in out ? out.needed : undefined));
  }

  const page = (body: Record<string, unknown>) => {
    const next = (body.response_metadata as { next_cursor?: string } | undefined)?.next_cursor;
    return { messages: (body.messages as SlackMessage[] | undefined) ?? [], nextCursor: next || null };
  };

  return {
    async history({ channel, oldest, latest, inclusive, cursor, limit }) {
      const body = await call("conversations.history", { channel, oldest, latest, inclusive, cursor, limit: limit ?? 200 });
      return page(body);
    },
    async replies({ channel, ts, cursor, limit }) {
      return page(await call("conversations.replies", { channel, ts, cursor, limit: limit ?? 200 }));
    },
    async postMessage({ channel, text }) {
      const body = await call(
        "chat.postMessage",
        { channel, text, unfurl_links: false, unfurl_media: false },
        true,
      );
      return { ts: String(body.ts) };
    },
    async permalink({ channel, ts }) {
      const key = `${channel}/${ts}`;
      const cached = permalinks.get(key);
      if (cached) return cached;
      const body = await call("chat.getPermalink", { channel, message_ts: ts });
      const link = String(body.permalink);
      // It is opened in a browser and handed to MCP clients, so only a web
      // address passes; callers already read a refusal here as "no link".
      if (!URL.canParse(link) || new URL(link).protocol !== "https:") {
        throw new SlackError("bad_response", "Slack answered with a permalink that is not an https address.");
      }
      permalinks.set(key, link);
      return link;
    },
    async user(id) {
      const cached = users.get(id);
      if (cached) return cached;
      const body = await call("users.info", { user: id });
      const u = (body.user ?? {}) as {
        name?: string;
        real_name?: string;
        is_bot?: boolean;
        profile?: { real_name?: string; display_name?: string };
      };
      const found = {
        name: u.real_name || u.profile?.real_name || u.profile?.display_name || u.name || id,
        isBot: u.is_bot === true,
      };
      users.set(id, found);
      return found;
    },
  };
}
