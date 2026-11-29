import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { slackSignature } from "../../lib/slack/signature";

// A fake Slack for integration and browser tests (spec §12): an incoming-webhook receiver (slice 1), the Web API
// methods a thread uses with a workspace, channels and their messages (slice 2), a signed-event sender that
// plays Slack calling Culpeo's Request URLs, and a `response_url` receiver for the answers a click gets (slice 4).
// It records every post and can answer from a queue of scripted replies.
// Never imported by production code.
//
// Production code posts to https://hooks.slack.com/… and https://slack.com/api/…; `fetch` here is a drop-in for the
// direct backend that sends those requests to this server instead, and refuses any other host, so a test can never
// reach the real Slack.

/** Slack's read methods take their arguments form-encoded (or in the query) and ignore a JSON body. */
const FORM_ONLY = new Set(["users.info", "users.list", "usergroups.list"]);

export type FakeReply = { status: number; body?: string; headers?: Record<string, string> };
export type FakePost = { path: string; body: { text: string; blocks: { type: string; block_id?: string; text?: { text: string }; elements?: { text: string }[] }[] } & Record<string, unknown>; receivedAt: number };

export type FakeMessage = {
  ts: string;
  channel: string;
  threadTs: string | null;
  broadcast: boolean;
  text: string;
  blocks: FakePost["body"]["blocks"];
  unfurlLinks: unknown;
  unfurlMedia: unknown;
  updates: number;
  deleted: boolean;
  postedAt: number;
};
export type FakeChannel = { id: string; name: string; private: boolean; archived: boolean; member: boolean };
export type FakeCall = { method: string; token: string | null; body: Record<string, unknown>; at: number };

export const FAKE_TEAM = { id: "T0FAKETEAM", name: "Fake Workspace" };
export const FAKE_BOT = { userId: "U0FAKEBOT", botId: "B0FAKEBOT" };
export const FAKE_TOKEN = "xoxb-fake-0000000000-workspace-token";
/** The app-level token Socket Mode opens a connection with (slice 6); a different credential from the bot token. */
export const FAKE_APP_TOKEN = "xapp-1-A0FAKEAPP-0000000000-fakeappleveltoken";
export const FAKE_SIGNING_SECRET = "0123456789abcdef0123456789abcdef";

export type FakeSlack = {
  origin: string;
  posts: FakePost[];
  /** A webhook URL in Slack's own shape, distinct per name, that this fake answers. */
  webhookUrl(name?: string): string;
  /** A click's `response_url` in Slack's own shape; what Culpeo posts to it lands in `responses`. */
  responseUrl(name?: string): string;
  /** Every ephemeral answer Culpeo sent to a `response_url`, in order. */
  responses: { path: string; body: Record<string, unknown> }[];
  /** Queue replies for one webhook URL, or for a Web API method by name; used up, it answers normally again. */
  reply(urlOrMethod: string, ...replies: FakeReply[]): void;
  postsTo(url: string): FakePost[];
  waitForPosts(count: number, timeoutMs?: number): Promise<FakePost[]>;
  // The workspace.
  team: { id: string; name: string };
  tokens: Set<string>;
  channels: Map<string, FakeChannel>;
  channel(id: string, options?: Partial<Omit<FakeChannel, "id">>): FakeChannel;
  messages: FakeMessage[];
  /** Every message in a channel, top level and replies, in the order Slack took them. */
  messagesIn(channel: string): FakeMessage[];
  calls: FakeCall[];
  userGroups: { id: string; name: string; handle: string }[] | "missing_scope";
  /**
   * The workspace's members, as `users.info` answers for them (slice 3). `email` null is Slack omitting the field
   * because `users:read.email` was declined; `teamId` other than the workspace's is a Slack Connect guest.
   */
  members: Map<string, FakeMember>;
  member(id: string, options?: Partial<Omit<FakeMember, "id">>): FakeMember;
  /** The next call to this method reaches Slack (and is recorded) but the caller hears nothing: a timeout. */
  timeoutNext(method: string): void;
  /** Slack's event for one of the bot's own posts, as the Events API would send it. */
  echoOf(message: FakeMessage, eventId?: string): Record<string, unknown>;
  fetch: typeof fetch;
  reset(): void;
  close(): Promise<void>;
};

export type FakeMember = {
  id: string;
  email: string | null;
  name: string | null;
  teamId: string | null;
  isBot: boolean;
  deleted: boolean;
};

/** A request as Slack sends it to a Request URL: the raw body signed with the signing secret. */
export function signedSlackRequest(url: string, body: string, options: { secret?: string; timestamp?: number; signature?: string; contentType?: string } = {}): Request {
  const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1_000));
  const signature = options.signature ?? slackSignature(options.secret ?? FAKE_SIGNING_SECRET, timestamp, body);
  return new Request(url, {
    method: "POST",
    headers: { "content-type": options.contentType ?? "application/json", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature },
    body,
  });
}

const SLACK_HOOKS = "https://hooks.slack.com";
// The real fetch, kept before any test swaps the global for this fake's (as a route test does).
const realFetch = globalThis.fetch;
const SLACK_API = "https://slack.com/api/";

function pathOf(url: string): string {
  if (url.startsWith(SLACK_HOOKS)) return url.slice(SLACK_HOOKS.length);
  if (url.startsWith(SLACK_API)) return `/api/${url.slice(SLACK_API.length)}`;
  return new URL(url).pathname;
}

export async function startFakeSlack(port = 0): Promise<FakeSlack> {
  const posts: FakePost[] = [];
  const responses: FakeSlack["responses"] = [];
  const queued = new Map<string, FakeReply[]>();
  const messages: FakeMessage[] = [];
  const calls: FakeCall[] = [];
  const channels = new Map<string, FakeChannel>();
  const tokens = new Set<string>([FAKE_TOKEN, FAKE_APP_TOKEN]);
  const timeouts = new Map<string, number>();
  let clock = 1_761_000_000;
  let sequence = 0;
  let sockets = 0;
  // Slack's ts: seconds and a six-digit counter, increasing, so a later message always sorts after an earlier one.
  const nextTs = () => `${clock}.${String(++sequence).padStart(6, "0")}`;
  const json = (response: ServerResponse, body: Record<string, unknown>, status = 200, headers: Record<string, string> = {}) => {
    response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
  };

  function webApi(method: string, token: string | null, body: Record<string, unknown>, response: ServerResponse) {
    calls.push({ method, token, body, at: Date.now() });
    const scripted = queued.get(`method:${method}`)?.shift();
    if (scripted) {
      response.writeHead(scripted.status, { "content-type": "application/json", ...scripted.headers }).end(scripted.body ?? JSON.stringify({ ok: false, error: "fatal_error" }));
      return;
    }
    if (!token || !tokens.has(token)) return json(response, { ok: false, error: "invalid_auth" });
    // A private channel the app is not in is invisible to it, so nothing here may admit one exists. Measured on
    // against a private channel the app was then invited to: before the invite both
    // conversations.join and chat.postMessage answered channel_not_found; after it, the join answered
    // method_not_supported_for_channel_type (below) and the post went through. This fake used to answer the
    // second to both, which implied the app could see a channel it could not.
    const channelOf = (id: unknown) => {
      const channel = typeof id === "string" ? channels.get(id) : undefined;
      return channel?.private && !channel.member ? undefined : channel;
    };
    switch (method) {
      case "auth.test":
        return json(response, { ok: true, url: "https://fake.slack.com/", team: fake.team.name, user: "culpeo-agent", team_id: fake.team.id, user_id: FAKE_BOT.userId, bot_id: FAKE_BOT.botId });
      case "conversations.join": {
        const channel = channelOf(body.channel);
        if (!channel) return json(response, { ok: false, error: "channel_not_found" });
        if (channel.archived) return json(response, { ok: false, error: "is_archived" });
        if (channel.private) return json(response, { ok: false, error: "method_not_supported_for_channel_type" });
        const already = channel.member;
        channel.member = true;
        return json(response, { ok: true, channel: { id: channel.id, name: channel.name, is_private: false, is_member: true }, ...(already ? { warning: "already_in_channel" } : {}) });
      }
      case "chat.postMessage": {
        const channel = channelOf(body.channel);
        if (!channel) return json(response, { ok: false, error: "channel_not_found" });
        if (channel.archived) return json(response, { ok: false, error: "is_archived" });
        if (!channel.member) return json(response, { ok: false, error: "not_in_channel" });
        const threadTs = typeof body.thread_ts === "string" ? body.thread_ts : null;
        const message: FakeMessage = {
          ts: nextTs(), channel: channel.id, threadTs, broadcast: body.reply_broadcast === true, text: String(body.text ?? ""),
          blocks: (body.blocks ?? []) as FakeMessage["blocks"], unfurlLinks: body.unfurl_links, unfurlMedia: body.unfurl_media, updates: 0, deleted: false, postedAt: Date.now(),
        };
        messages.push(message);
        return json(response, { ok: true, channel: channel.id, ts: message.ts, message: { text: message.text } });
      }
      case "chat.update": {
        const channel = channelOf(body.channel);
        if (!channel) return json(response, { ok: false, error: "channel_not_found" });
        if (channel.archived) return json(response, { ok: false, error: "is_inactive" });
        const message = messages.find((m) => m.channel === channel.id && m.ts === body.ts && !m.deleted);
        if (!message) return json(response, { ok: false, error: "message_not_found" });
        message.text = String(body.text ?? "");
        message.blocks = (body.blocks ?? []) as FakeMessage["blocks"];
        message.updates++;
        return json(response, { ok: true, channel: channel.id, ts: message.ts, text: message.text });
      }
      case "chat.delete": {
        const message = messages.find((m) => m.channel === body.channel && m.ts === body.ts && !m.deleted);
        if (!message) return json(response, { ok: false, error: "message_not_found" });
        message.deleted = true;
        return json(response, { ok: true, channel: message.channel, ts: message.ts });
      }
      case "users.info": {
        const member = fake.members.get(String(body.user ?? ""));
        if (!member) return json(response, { ok: false, error: "user_not_found" });
        return json(response, {
          ok: true,
          user: {
            id: member.id,
            name: member.name ?? member.id,
            real_name: member.name ?? undefined,
            team_id: member.teamId ?? undefined,
            is_bot: member.isBot,
            deleted: member.deleted,
            // Slack omits the key entirely without the optional scope, rather than sending null.
            profile: { real_name: member.name ?? undefined, ...(member.email ? { email: member.email } : {}) },
          },
        });
      }
      case "apps.connections.open":
        // Slack answers a one-use wss:// URL on its own host, and only the app-level token may ask (Appendix A §3).
        if (!token.startsWith("xapp-")) return json(response, { ok: false, error: "not_allowed_token_type" });
        return json(response, { ok: true, url: `wss://wss-primary.slack.com/link/?ticket=fake-${++sockets}&app_id=A0FAKEAPP` });
      // The picker's list of people. Bots and deactivated accounts are returned as Slack returns them — the
      // backend is what filters them out, so a test can prove it does.
      case "users.list":
        if (fake.userGroups === "missing_scope") return json(response, { ok: false, error: "missing_scope", needed: "users:read" });
        return json(response, {
          ok: true,
          members: [...fake.members.values()].map((m) => ({
            id: m.id,
            name: m.name?.toLowerCase().replace(/[^a-z0-9]+/g, ".") ?? m.id.toLowerCase(),
            team_id: m.teamId ?? fake.team.id,
            deleted: m.deleted ?? false,
            is_bot: m.isBot ?? false,
            profile: { real_name: m.name ?? null, email: m.email ?? undefined },
          })),
          response_metadata: { next_cursor: "" },
        });
      case "usergroups.list":
        if (fake.userGroups === "missing_scope") return json(response, { ok: false, error: "missing_scope", needed: "usergroups:read" });
        return json(response, { ok: true, usergroups: fake.userGroups.map((g) => ({ ...g, team_id: fake.team.id, is_usergroup: true })) });
      default:
        return json(response, { ok: false, error: "unknown_method" });
    }
  }

  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const path = request.url ?? "/";
    const raw = Buffer.concat(chunks).toString("utf8");
    if (request.method === "POST" && path.startsWith("/api/")) {
      let body: Record<string, unknown> = {};
      const method = path.slice(5);
      if (String(request.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded")) {
        body = Object.fromEntries(new URLSearchParams(raw));
      } else if (FORM_ONLY.has(method)) {
        // As Slack does: these read methods ignore a JSON body, so users.info answers user_not_found.
        body = {};
      } else {
        try {
          body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        } catch {
          return json(response, { ok: false, error: "invalid_json" });
        }
      }
      const auth = request.headers.authorization;
      return webApi(method, auth?.startsWith("Bearer ") ? auth.slice(7) : null, body, response);
    }
    // A click's answer: same shape as a webhook post, different URL, and no token either way.
    if (request.method === "POST" && path.startsWith("/actions/")) {
      try {
        responses.push({ path, body: JSON.parse(raw) as Record<string, unknown> });
      } catch {
        response.writeHead(400).end("invalid_payload");
        return;
      }
      response.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    if (request.method !== "POST" || !path.startsWith("/services/")) {
      response.writeHead(404).end("no_service");
      return;
    }
    const reply = queued.get(path)?.shift() ?? { status: 200, body: "ok" };
    // Slack records nothing it refused; the fake does the same, so `posts` is what reached the channel.
    if (reply.status === 200) {
      let body: FakePost["body"];
      try {
        body = JSON.parse(raw);
      } catch {
        response.writeHead(400).end("invalid_payload");
        return;
      }
      posts.push({ path, body, receivedAt: Date.now() });
    }
    response.writeHead(reply.status, { "content-type": "text/plain", ...reply.headers }).end(reply.body ?? (reply.status === 200 ? "ok" : ""));
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let hooks = 0;
  let actions = 0;
  let events = 0;
  const fake: FakeSlack = {
    origin,
    posts,
    responses,
    team: { ...FAKE_TEAM },
    tokens,
    channels,
    messages,
    calls,
    userGroups: [{ id: "S0SALES1", name: "Sales team", handle: "sales" }, { id: "S0SUPPORT", name: "Support", handle: "support" }],
    members: new Map<string, FakeMember>(),
    member(id, options = {}) {
      const existing = fake.members.get(id);
      const member: FakeMember = existing
        ? Object.assign(existing, options)
        : { id, email: null, name: null, teamId: FAKE_TEAM.id, isBot: false, deleted: false, ...options };
      fake.members.set(id, member);
      return member;
    },
    webhookUrl(name) {
      const secret = (name ?? `fakehook${++hooks}`).replace(/[^A-Za-z0-9]/g, "").padEnd(8, "0").slice(0, 64);
      return `${SLACK_HOOKS}/services/T0FAKETEAM/B0FAKEHOOK/${secret}`;
    },
    responseUrl(name) {
      const secret = (name ?? `fakeaction${++actions}`).replace(/[^A-Za-z0-9]/g, "").padEnd(8, "0").slice(0, 64);
      return `${SLACK_HOOKS}/actions/T0FAKETEAM/B0FAKEACT/${secret}`;
    },
    reply(urlOrMethod, ...replies) {
      const key = urlOrMethod.includes("://") ? pathOf(urlOrMethod) : `method:${urlOrMethod}`;
      queued.set(key, [...(queued.get(key) ?? []), ...replies]);
    },
    postsTo(url) {
      const path = pathOf(url);
      return posts.filter((post) => post.path === path);
    },
    async waitForPosts(count, timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs;
      while (posts.length < count) {
        if (Date.now() > deadline) throw new Error(`fake Slack: expected ${count} posts, saw ${posts.length}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return posts.slice(0, count);
    },
    channel(id, options = {}) {
      const channel: FakeChannel = { id, name: options.name ?? id.toLowerCase(), private: options.private ?? false, archived: options.archived ?? false, member: options.member ?? false };
      channels.set(id, channel);
      return channel;
    },
    messagesIn(channel) {
      return messages.filter((message) => message.channel === channel && !message.deleted);
    },
    timeoutNext(method) {
      timeouts.set(method, (timeouts.get(method) ?? 0) + 1);
    },
    echoOf(message, eventId) {
      return {
        token: "deprecated-verification-token",
        team_id: fake.team.id,
        api_app_id: "A0FAKEAPP",
        type: "event_callback",
        event_id: eventId ?? `Ev0FAKE${++events}`,
        event_time: Math.floor(Date.now() / 1_000),
        authorizations: [{ team_id: fake.team.id, user_id: FAKE_BOT.userId, is_bot: true }],
        event: {
          type: "message", channel: message.channel, user: FAKE_BOT.userId, bot_id: FAKE_BOT.botId, app_id: "A0FAKEAPP", text: message.text,
          blocks: message.blocks, ts: message.ts, ...(message.threadTs ? { thread_ts: message.threadTs } : {}), team: fake.team.id, channel_type: "channel",
        },
      };
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith(`${SLACK_HOOKS}/`) && !url.startsWith(SLACK_API)) throw new TypeError(`fake Slack refuses ${new URL(url).host}`);
      const response = await realFetch(`${origin}${pathOf(url)}`, { ...init, signal: undefined });
      const method = url.startsWith(SLACK_API) ? url.slice(SLACK_API.length) : null;
      if (method && (timeouts.get(method) ?? 0) > 0) {
        timeouts.set(method, timeouts.get(method)! - 1);
        // Slack did it; the caller never heard.
        throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
      }
      return response;
    }) as typeof fetch,
    reset() {
      posts.length = 0;
      responses.length = 0;
      messages.length = 0;
      calls.length = 0;
      queued.clear();
      channels.clear();
      timeouts.clear();
      tokens.clear();
      tokens.add(FAKE_TOKEN);
      tokens.add(FAKE_APP_TOKEN);
      fake.team = { ...FAKE_TEAM };
      fake.userGroups = [{ id: "S0SALES1", name: "Sales team", handle: "sales" }, { id: "S0SUPPORT", name: "Support", handle: "support" }];
      fake.members.clear();
      clock += 1_000;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  return fake;
}
