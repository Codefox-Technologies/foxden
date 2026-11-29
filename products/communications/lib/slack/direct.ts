import type { SlackMessage } from "./block-kit";
import { SLACK_API as SLACK_ORIGIN, SLACK_CHANNEL_CODES, slackCall } from "@codefox/shared/integrations/slack";
import type { SlackBackend, SlackIdentity, SlackMember, SlackUserGroup, SlackUserProfile, WebApiOutcome, WebhookOutcome } from "./backend";

// The direct backend (spec §5.1): the operator's own Slack app, over HTTPS from this server. Incoming webhooks
// (slice 1) and the Web API with the operator's bot token (slice 2).

// The webhook errors Slack documents (Appendix A §6), and the HTTP statuses it answers them with, that mean the URL
// itself no longer works. Anything else in the 4xx range is a refusal of this one payload.
const REJECTED_CODES = new Set(["no_service", "no_service_id", "no_team", "team_disabled", "invalid_token", "channel_is_archived", "channel_not_found", "action_prohibited", "no_active_hooks"]);
const REJECTED_STATUSES = new Set([403, 404, 410]);
const CODE = /^[a-z][a-z0-9_]{1,40}$/;
const TIMEOUT_MS = 10_000;
// Slack sends Retry-After with every 429; a missing or unreadable one waits this long rather than hammering.
const DEFAULT_RETRY_AFTER_MS = 30_000;

/** Slack's Web API. Every call goes here and nowhere else, so the bot token can only ever reach Slack. */
export const SLACK_API = `${SLACK_ORIGIN}/api`;

/** The codes a delivery is held with while its channel is missing: Check releases these and only these. */
export const CHANNEL_HOLD_CODES = [...SLACK_CHANNEL_CODES, "channel_missing"];

function retryAfterMs(header: string | null): number {
  if (!header?.trim()) return DEFAULT_RETRY_AFTER_MS;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 3_600) * 1_000 : DEFAULT_RETRY_AFTER_MS;
}

export async function classifyWebhookResponse(response: Response): Promise<WebhookOutcome> {
  if (response.status === 200) return { kind: "sent" };
  if (response.status === 429) return { kind: "rate_limited", retryAfterMs: retryAfterMs(response.headers.get("retry-after")) };
  if (response.status >= 500) return { kind: "retry", code: `http_${response.status}` };
  // Slack's body is a bare error code (`no_service`); anything else is never read further, logged or stored.
  const body = (await response.text().catch(() => "")).trim().slice(0, 64);
  const code = CODE.test(body) ? body : `http_${response.status}`;
  if (REJECTED_CODES.has(code) || REJECTED_STATUSES.has(response.status)) return { kind: "rejected", code };
  return { kind: "refused", code };
}

const SLACK_ID = /^[A-Z][A-Z0-9]{2,30}$/;
const TS = /^[0-9]{1,12}\.[0-9]{1,8}$/;
const str = (value: unknown, max = 200): string | null => (typeof value === "string" && value.length > 0 && value.length <= max ? value : null);

export function directBackend(fetcher: typeof fetch = fetch): SlackBackend {
  // The token travels in a header, never in the body or the URL, and a redirect is never followed (shared client).
  // Slack's read methods (users.info, users.list, usergroups.list) take their arguments form-encoded and ignore a
  // JSON body: users.info then answers `user_not_found` for every author and users.list drops its limit
  // (against a real workspace). The write methods take JSON.
  const call = <T>(method: string, token: string, payload: Record<string, unknown>, pick: (body: Record<string, unknown>) => T | null, encoding: "json" | "form" = "json"): Promise<WebApiOutcome<T>> =>
    slackCall({ token, method, params: payload, origin: SLACK_ORIGIN, timeoutMs: TIMEOUT_MS, fetch: fetcher, encoding }, pick);

  const ts = (body: Record<string, unknown>) => {
    const value = str(body.ts, 40);
    return value && TS.test(value) ? { ts: value } : null;
  };

  // A plain JSON POST to a Slack URL that is itself the credential: an incoming webhook, or a click's
  // `response_url`. Both answer the same way, and neither takes a token.
  async function postTo(url: string, payload: unknown): Promise<WebhookOutcome> {
    let response: Response;
    try {
      response = await fetcher(url, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify(payload),
        // A webhook never redirects; following one would post a notice somewhere the operator did not choose.
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      // A timeout may have posted it (an uncertain send); a refused connection did not. Neither message is kept:
      // fetch's errors can carry the URL.
      const name = error instanceof Error ? error.name : "";
      return { kind: "retry", code: name === "TimeoutError" || name === "AbortError" ? "ambiguous" : "network" };
    }
    if (response.status >= 300 && response.status < 400) return { kind: "refused", code: `http_${response.status}` };
    return classifyWebhookResponse(response);
  }

  return {
    postWebhook: (url: string, message: SlackMessage) => postTo(url, message),

    // `replace_original: false` is explicit: the card belongs to the channel and must not be rewritten into one
    // person's refusal. Ephemeral is also Slack's default, and is stated here for the same reason.
    respond: (responseUrl, message) => postTo(responseUrl, { response_type: "ephemeral", replace_original: false, text: message.text }),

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

    // One page, people only. A picker is a list somebody reads, so the cap is the honest shape of it rather than a
    // loop that pages a 10,000-person workspace into a dropdown; the paste field stays for anyone past it.
    listMembers: (token) => call<SlackMember[]>("users.list", token, { limit: 200 }, (body) => {
      if (!Array.isArray(body.members)) return null;
      return body.members.flatMap((member: Record<string, unknown>) => {
        const id = str(member?.id, 40);
        if (!id || !SLACK_ID.test(id) || !id.startsWith("U")) return [];
        // Bots cannot be handed a conversation, and a deactivated account would be mentioned and never answer.
        if (member.is_bot === true || member.deleted === true) return [];
        const profile = member?.profile as Record<string, unknown> | undefined;
        const name = str(profile?.real_name, 200) ?? str(member?.real_name, 200) ?? str(member?.name, 200) ?? id;
        return [{ id, name, handle: str(member?.name, 200) ?? "" }];
      });
    }, "form").then((outcome) =>
      // `users:read` is not optional for this app, but a reinstall can drop it; that is a refusal of this call and
      // not a broken token, exactly as the group picker treats its own scope.
      outcome.kind === "token" && outcome.code === "missing_scope" ? { kind: "refused", code: "missing_scope" } : outcome),

    listUserGroups: (token) => call<SlackUserGroup[]>("usergroups.list", token, {}, (body) => {
      if (!Array.isArray(body.usergroups)) return null;
      return body.usergroups.flatMap((group: Record<string, unknown>) => {
        const id = str(group?.id, 40);
        return id && SLACK_ID.test(id) && id.startsWith("S") ? [{ id, name: str(group.name) ?? id, handle: str(group.handle) ?? "" }] : [];
      });
    }, "form").then((outcome) =>
      // The picker's scope is optional (spec §8): declined, it is a refusal of this call, never a broken token.
      outcome.kind === "token" && outcome.code === "missing_scope" ? { kind: "refused", code: "missing_scope" } : outcome),
  };
}
