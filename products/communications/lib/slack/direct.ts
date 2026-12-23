import { SLACK_API as SLACK_ORIGIN, SLACK_CHANNEL_CODES, slackCall } from "@codefox/shared/integrations/slack";
import type { SlackBackend, SlackIdentity, SlackUserProfile, WebApiOutcome } from "./backend";

// The direct backend (spec §5.1): the operator's own Slack app, over HTTPS from this server, with its bot token.

const TIMEOUT_MS = 10_000;

/** The codes a delivery is held with while its channel is missing: Check releases these and only these. */
export const CHANNEL_HOLD_CODES = [...SLACK_CHANNEL_CODES, "channel_missing"];

const SLACK_ID = /^[A-Z][A-Z0-9]{2,30}$/;
const TS = /^[0-9]{1,12}\.[0-9]{1,8}$/;
const str = (value: unknown, max = 200): string | null => (typeof value === "string" && value.length > 0 && value.length <= max ? value : null);

export function directBackend(fetcher: typeof fetch = fetch): SlackBackend {
  // The token travels in a header, never in the body or the URL, and a redirect is never followed.
  // users.info takes its arguments form-encoded and ignores a JSON body: it then answers `user_not_found` for every
  // author. The write methods take JSON.
  const call = <T>(method: string, token: string, payload: Record<string, unknown>, pick: (body: Record<string, unknown>) => T | null, encoding: "json" | "form" = "json"): Promise<WebApiOutcome<T>> =>
    slackCall({ token, method, params: payload, origin: SLACK_ORIGIN, timeoutMs: TIMEOUT_MS, fetch: fetcher, encoding }, pick);

  const ts = (body: Record<string, unknown>) => {
    const value = str(body.ts, 40);
    return value && TS.test(value) ? { ts: value } : null;
  };

  return {
    // A click's `response_url` is itself the credential, so no token goes with it, and a redirect is never followed.
    // `replace_original: false` is explicit: the card belongs to the channel and must not be rewritten into one
    // person's refusal. Ephemeral is also Slack's default, and is stated here for the same reason.
    respond: async (responseUrl, message) => {
      await fetcher(responseUrl, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ response_type: "ephemeral", replace_original: false, text: message.text }),
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    },

    whoAmI: (token) => call<SlackIdentity>("auth.test", token, {}, (body) => {
      const teamId = str(body.team_id, 40);
      const botUserId = str(body.user_id, 40);
      const botId = str(body.bot_id, 40);
      // A user token answers auth.test too, without bot_id: Culpeo needs the app's bot.
      if (!teamId || !botUserId || !botId || ![teamId, botUserId, botId].every((id) => SLACK_ID.test(id))) return null;
      return { teamId, teamName: str(body.team) ?? teamId, botUserId, botId };
    }),

    post: (token, post) => call("chat.postMessage", token, {
      channel: post.channel,
      ...(post.threadTs ? { thread_ts: post.threadTs } : {}),
      ...(post.threadTs && post.broadcast ? { reply_broadcast: true } : {}),
      ...post.message,
      // Slack never fetches a URL a visitor typed (spec §5.6).
      unfurl_links: false,
      unfurl_media: false,
    }, ts),

    update: (token, input) => call("chat.update", token, { channel: input.channel, ts: input.ts, text: input.message.text, blocks: input.message.blocks }, ts),

    delete: (token, input) => call("chat.delete", token, { channel: input.channel, ts: input.ts }, () => true as const),

    joinChannel: (token, channel) => call("conversations.join", token, { channel }, (body) => {
      const info = body.channel as Record<string, unknown> | undefined;
      return { name: str(info?.name, 80) };
    }),

    userProfile: (token, userId) => call<SlackUserProfile>("users.info", token, { user: userId }, (body) => {
      const user = body.user as Record<string, unknown> | undefined;
      const id = str(user?.id, 40);
      if (!id || !SLACK_ID.test(id)) return null;
      const profile = user?.profile as Record<string, unknown> | undefined;
      // Slack omits the address entirely without `users:read.email`, which is optional at install: null means
      // "Slack did not say", and the relay refuses rather than guessing from a display name.
      const email = str(profile?.email, 320);
      return {
        id,
        email: email && email.includes("@") ? email : null,
        name: str(profile?.real_name, 200) ?? str(user?.real_name, 200) ?? str(user?.name, 200),
        teamId: str(user?.team_id, 40),
        isBot: user?.is_bot === true,
        deleted: user?.deleted === true,
      };
    }, "form"),

    openSocket: (appToken) => call<{ url: string }>("apps.connections.open", appToken, {}, (body) => {
      const url = str(body.url, 2_000);
      // Only Slack's own socket host: a URL from a tampered answer must not become a connection this worker opens.
      return url && /^wss:\/\/[a-z0-9.-]+\.slack\.com\//.test(url) ? { url } : null;
    }),
  };
}
