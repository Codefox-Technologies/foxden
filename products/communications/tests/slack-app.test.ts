import { describe, expect, it } from "vitest";
import { type SlackMessage } from "@/lib/slack/block-kit";
import { directBackend } from "@/lib/slack/direct";
import { echoOf } from "@/lib/slack/inbound";
import { planSlack, type AppPlanContext, type PlanInput, type SlackChange } from "@/lib/slack/plan";
import {
  renderCard,
  renderHandoff,
  renderMirror,
  renderReopened,
  renderResolved,
  renderTranscript,
  type CardView,
  type MirrorLayout,
  type SlackContent,
  type SlackMention,
} from "@/lib/slack/render";
import { SIGNATURE_WINDOW_SECONDS, slackSignature, verifySlackSignature } from "@/lib/slack/signature";

const CONVERSATION = "4f2a9c1e-0000-4000-8000-000000000001";
const DELIVERY = "00000000-0000-4000-8000-0000000000d1";
const AT = new Date("2026-10-21T21:43:00Z");
const BASE = "https://agent.example.com";
const SENTINEL = { name: "Zelda Sentinelname", message: "SENTINEL-MESSAGE-7731", told: "SENTINEL-TOLD-LINE" };
const GROUP: SlackMention = { kind: "group", groupId: "S0SALES1" , userId: null };
const NONE: SlackMention = { kind: "none", groupId: null , userId: null };

describe("signature verification", () => {
  const secret = "8f742231b10e8888abcd99yyyzzz85a5";
  const body = '{"type":"event_callback","event_id":"Ev01"}';
  const now = 1_761_084_180;
  const signed = (overrides: Partial<Parameters<typeof verifySlackSignature>[0]> = {}) => verifySlackSignature({
    signingSecret: secret, timestamp: String(now), signature: slackSignature(secret, String(now), body), rawBody: body, nowSeconds: now, ...overrides,
  });

  it("accepts Slack's v0 HMAC-SHA256 over v0:timestamp:raw body, as Slack documents it", () => {
    expect(slackSignature(secret, "1531420618", "token=xyz&team_id=T1DC2JH3J")).toMatch(/^v0=[0-9a-f]{64}$/);
    expect(signed()).toBe("ok");
    expect(signed({ rawBody: Buffer.from(body) })).toBe("ok");
  });

  it("refuses a wrong secret and a tampered body", () => {
    expect(signed({ signingSecret: "0000000000000000000000000000000f" })).toBe("bad_signature");
    expect(signed({ rawBody: body.replace("Ev01", "Ev02") })).toBe("bad_signature");
    // A re-serialised body is not the body Slack signed: one space is enough.
    expect(signed({ rawBody: JSON.stringify(JSON.parse(body), null, 1) })).toBe("bad_signature");
  });

  it("refuses a timestamp more than 300 s from now, either way, and accepts one at the edge", () => {
    const at = (skew: number) => {
      const timestamp = String(now + skew);
      return verifySlackSignature({ signingSecret: secret, timestamp, signature: slackSignature(secret, timestamp, body), rawBody: body, nowSeconds: now });
    };
    expect(SIGNATURE_WINDOW_SECONDS).toBe(300);
    expect(at(-301)).toBe("stale");
    expect(at(301)).toBe("stale");
    expect(at(-300)).toBe("ok");
    expect(at(300)).toBe("ok");
  });

  it("a captured request replayed after the window is refused, whatever its signature", () => {
    const captured = { timestamp: String(now), signature: slackSignature(secret, String(now), body) };
    expect(verifySlackSignature({ signingSecret: secret, ...captured, rawBody: body, nowSeconds: now + 60 })).toBe("ok");
    expect(verifySlackSignature({ signingSecret: secret, ...captured, rawBody: body, nowSeconds: now + 301 })).toBe("stale");
  });

  it("refuses missing headers and malformed values without comparing", () => {
    expect(signed({ signature: null })).toBe("missing");
    expect(signed({ timestamp: null })).toBe("missing");
    expect(signed({ timestamp: "12a" })).toBe("stale");
    expect(signed({ signature: "v1=abc" })).toBe("bad_signature");
    expect(signed({ signature: `${slackSignature(secret, String(now), body)}00` })).toBe("bad_signature");
  });
});

function card(overrides: Partial<CardView> = {}): CardView {
  return {
    deliveryId: DELIVERY, content: "full", mention: GROUP, inboxName: "Website", visitorName: "Sam Lee", quote: "Can we get a quote for 40 seats with SSO?",
    needsPeople: true, holder: { kind: "waiting", since: AT }, reason: "missing_evidence", activity: null, summary: null,
    agentHolds: false, canReturnToAgent: false, conversationId: CONVERSATION, baseUrl: BASE, ...overrides,
  };
}

const mirror = (layout: MirrorLayout) => renderMirror({ ...layout, deliveryId: DELIVERY, conversationId: CONVERSATION, baseUrl: BASE });

describe("thread layouts (spec §6.1 to §6.6)", () => {
  it("at metadata nothing the visitor wrote or is, nor the line they were told, reaches any layout", () => {
    const at = { content: "metadata" as SlackContent, visitorName: null };
    const messages: SlackMessage[] = [
      renderCard(card({ ...at, quote: null, mention: GROUP, activity: { messages: 3, lastVisitorAt: AT } })),
      renderHandoff({ deliveryId: DELIVERY, ...at, mention: GROUP, reason: "budget", toldLine: null, keepsAnswering: false }),
      renderResolved({ deliveryId: DELIVERY, ...at, by: "Ana Ruiz", at: AT }),
      renderReopened({ deliveryId: DELIVERY, ...at, mention: null }),
    ];
    // Even handed the visitor's words, the renderer at metadata does not use them.
    messages.push(renderCard(card({ content: "metadata", visitorName: SENTINEL.name, quote: SENTINEL.message, activity: { messages: 1, lastVisitorAt: null } })));
    messages.push(renderHandoff({ deliveryId: DELIVERY, content: "metadata", mention: NONE, visitorName: SENTINEL.name, reason: null, toldLine: SENTINEL.told, keepsAnswering: false }));
    for (const message of messages) {
      const text = JSON.stringify(message);
      for (const value of Object.values(SENTINEL)) expect(text).not.toContain(value);
      expect(text).not.toContain("Zelda");
    }
    expect(messages[0]!.text).toBe("<!subteam^S0SALES1> A visitor needs a person · Website");
    expect(messages[1]!.blocks[1]).toMatchObject({ elements: [{ text: "The visitor was told the team will reply." }] });
  });

  it("escapes every text it is given: a typed <!here> pings nobody and no link can be forged", () => {
    const hostile = "<!here> <https://evil.example|Open in Culpeo> <@U0BOSS> & co";
    const all = JSON.stringify([
      renderCard(card({ visitorName: hostile, quote: hostile, mention: null })),
      mirror({ role: "visitor", authorName: hostile, body: hostile, at: AT, attachments: 0 }),
      mirror({ role: "agent", authorName: "Assistant", body: hostile, at: AT, citations: [{ title: hostile, versionNumber: 1 }] }),
      renderTranscript({ deliveryId: DELIVERY, earlier: 0, conversationId: CONVERSATION, baseUrl: BASE, lines: [{ role: "staff", authorName: hostile, body: hostile, at: AT }] }),
      renderHandoff({ deliveryId: DELIVERY, content: "full", mention: NONE, visitorName: hostile, reason: null, toldLine: hostile, keepsAnswering: false }),
    ]);
    for (const token of ["<!here>", "<https://evil.example", "<@U0BOSS>"]) expect(all).not.toContain(token);
    expect(all).toContain("&lt;!here&gt;");
  });
});

describe("planning a thread (spec §5.3)", () => {
  const app = (overrides: Partial<AppPlanContext> = {}): AppPlanContext => ({
    content: "full", openThreadsFor: "needs_people", channelId: "C0WEBSITE", thread: { channelId: "C0WEBSITE" }, messages: 3, latestMessageId: "m9", ...overrides,
  });
  const plan = (change: SlackChange, context: Partial<AppPlanContext> = {}, handledBy: "agent" | "people" = "people") => planSlack({
    delivery: "app", conversation: { id: CONVERSATION, inboxId: "i", handledBy }, change, app: app(context),
  } as PlanInput).map((d) => [d.kind, d.dedupeKey, d.target === "app" ? d.ref : null]);
  const visitor = (isNew: boolean, reopened = false): SlackChange => ({ change: "visitor_message", messageId: "m1", isNew, reopened });

  it("opens a thread at the needs-people moments, with the mention, and Conversation so far when there is more than one message", () => {
    expect(plan(visitor(true), { thread: null, messages: 1 })).toEqual([["thread_open", `thread:${CONVERSATION}`, { reason: "new", messageId: "m1", mention: true }]]);
    expect(plan({ change: "handoff", auditId: "a1", reason: "missing_evidence", messageId: null }, { thread: null }, "agent")).toEqual([
      ["thread_open", `thread:${CONVERSATION}`, { reason: "handoff", messageId: null, mention: true }],
      ["transcript", `transcript:${CONVERSATION}`, { throughMessageId: "m9" }],
    ]);
    expect(plan(visitor(false, true), { thread: null })[0]).toEqual(["thread_open", `thread:${CONVERSATION}`, { reason: "reopened", messageId: "m1", mention: true }]);
    // No transcript at metadata: nothing anyone wrote leaves.
    expect(plan({ change: "handoff", auditId: "a1", reason: "budget", messageId: null }, { thread: null, content: "metadata" }, "agent")).toHaveLength(1);
  });

  it("opens nothing while the agent holds it, unless the inbox opens a thread for every conversation (then without a mention)", () => {
    expect(plan(visitor(true), { thread: null }, "agent")).toEqual([]);
    expect(plan(visitor(true), { thread: null, openThreadsFor: "every_conversation", messages: 1 }, "agent")).toEqual([["thread_open", `thread:${CONVERSATION}`, { reason: "every_conversation", messageId: "m1", mention: false }]]);
    expect(plan({ change: "agent_message", messageId: "m2" }, { thread: null })).toEqual([]);
    expect(plan({ change: "staff_message", messageId: "m2", note: false }, { thread: null })).toEqual([]);
    expect(plan({ change: "updated", auditId: "a2", resolved: true }, { thread: null })).toEqual([]);
  });

  it("at summary nothing is mirrored and no transcript is posted: the card's summary is the whole of it", () => {
    expect(plan(visitor(false), { content: "summary" })).toEqual([["card", null, {}]]);
    expect(plan({ change: "agent_message", messageId: "m2" }, { content: "summary" })).toEqual([["card", null, {}]]);
    expect(plan({ change: "staff_message", messageId: "m4", note: false }, { content: "summary" })).toEqual([["card", null, {}]]);
    expect(plan({ change: "handoff", auditId: "a1", reason: "budget", messageId: null }, { thread: null, content: "summary" }, "agent")).toHaveLength(1);
    // A summary run that ended, however it ended, updates the card and nothing else.
    expect(plan({ change: "summary_ready", runId: "r1" }, { content: "summary" })).toEqual([["card", null, {}]]);
  });

  it("at full every message is mirrored; at metadata only the card changes", () => {
    expect(plan(visitor(false))).toEqual([["message", "msg:m1", { messageId: "m1" }]]);
    expect(plan(visitor(false), { content: "metadata" })).toEqual([["card", null, {}]]);
    expect(plan({ change: "agent_message", messageId: "m2" })).toEqual([["message", "msg:m2", { messageId: "m2" }]]);
    expect(plan({ change: "still_waiting", messageId: "m3", reason: "missing_evidence" })).toEqual([["message", "msg:m3", { messageId: "m3", stillWaiting: true, reason: "missing_evidence" }]]);
    expect(plan({ change: "agent_message", messageId: "m2" }, { content: "metadata" })).toEqual([["card", null, {}]]);
    expect(plan({ change: "staff_message", messageId: "m4", note: false })).toEqual([["message", "msg:m4", { messageId: "m4" }], ["card", null, {}]]);
    expect(plan({ change: "staff_message", messageId: "m5", note: true })).toEqual([["note", "msg:m5", { messageId: "m5" }], ["card", null, {}]]);
    expect(plan({ change: "staff_message", messageId: "m5", note: true }, { content: "metadata" })).toEqual([["card", null, {}]]);
  });
});

describe("Slack's Web API answers", () => {
  it("sends the token in the header, never in the body or URL, and asks Slack not to unfurl", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const backend = directBackend((async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ ok: true, ts: "1761.000002", channel: "C0WEBSITE" }));
    }) as unknown as typeof fetch);
    const message: SlackMessage = { text: "t", blocks: [{ type: "section", text: { type: "mrkdwn", text: "t" } }] };
    expect(await backend.post("xoxb-secret-token-123", { channel: "C0WEBSITE", threadTs: "1761.000001", broadcast: true, message })).toEqual({ kind: "ok", value: { ts: "1761.000002" } });
    expect(seen[0]!.url).toBe("https://slack.com/api/chat.postMessage");
    expect(seen[0]!.init.headers).toMatchObject({ authorization: "Bearer xoxb-secret-token-123" });
    expect(String(seen[0]!.init.body)).not.toContain("xoxb-secret");
    expect(JSON.parse(String(seen[0]!.init.body))).toMatchObject({ channel: "C0WEBSITE", thread_ts: "1761.000001", reply_broadcast: true, unfurl_links: false, unfurl_media: false });
    const timeout = directBackend((async () => { throw Object.assign(new Error("xoxb-secret timed out"), { name: "TimeoutError" }); }) as typeof fetch);
    expect(await timeout.post("xoxb-secret-token-123", { channel: "C0WEBSITE", message })).toEqual({ kind: "retry", code: "ambiguous" });
  });

  it("sends the read methods form-encoded, which is the only way Slack reads their arguments", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const backend = directBackend((async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ ok: true, user: { id: "U0PERSON", team_id: "T0CODEFOX", profile: { email: "a@example.test" } }, members: [], usergroups: [] }));
    }) as unknown as typeof fetch);
    await backend.userProfile("xoxb-a", "U0PERSON");
    await backend.listMembers("xoxb-a");
    await backend.listUserGroups("xoxb-a");
    expect(seen.map((s) => [s.url, (s.init.headers as Record<string, string>)["content-type"], String(s.init.body)])).toEqual([
      ["https://slack.com/api/users.info", "application/x-www-form-urlencoded", "user=U0PERSON"],
      ["https://slack.com/api/users.list", "application/x-www-form-urlencoded", "limit=200"],
      ["https://slack.com/api/usergroups.list", "application/x-www-form-urlencoded", ""],
    ]);
  });

  it("auth.test must name a bot: a user token is not a bot token", async () => {
    const answering = (body: unknown) => directBackend((async () => new Response(JSON.stringify(body))) as typeof fetch);
    expect(await answering({ ok: true, team: "Codefox", team_id: "T0CODEFOX", user_id: "U0BOT", bot_id: "B0BOT" }).whoAmI("xoxb-a")).toEqual({ kind: "ok", value: { teamId: "T0CODEFOX", teamName: "Codefox", botUserId: "U0BOT", botId: "B0BOT" } });
    expect(await answering({ ok: true, team: "Codefox", team_id: "T0CODEFOX", user_id: "U0PERSON" }).whoAmI("xoxp-a")).toEqual({ kind: "refused", code: "invalid_response" });
    expect(await answering({ ok: false, error: "missing_scope" }).listUserGroups("xoxb-a")).toEqual({ kind: "refused", code: "missing_scope" });
  });
});

describe("channel links and echoes", () => {
  it("an echo is the bot's own message with a delivery's marker on its first block; nothing else is", () => {
    const event = { type: "message", channel: "C0WEBSITE", bot_id: "B0BOT", ts: "1761.000003", thread_ts: "1761.000001", blocks: [{ type: "section", block_id: `cf:${DELIVERY}` }] };
    expect(echoOf(event, "B0BOT")).toEqual({ deliveryId: DELIVERY, ts: "1761.000003", channel: "C0WEBSITE", threadTs: "1761.000001" });
    expect(echoOf({ ...event, thread_ts: undefined }, "B0BOT")).toMatchObject({ threadTs: null });
    expect(echoOf(event, "B0OTHER")).toBeNull();
    expect(echoOf({ ...event, bot_id: undefined, user: "U0PERSON" }, "B0BOT")).toBeNull();
    expect(echoOf({ ...event, blocks: [{ type: "section", block_id: "abc" }] }, "B0BOT")).toBeNull();
    expect(echoOf({ type: "message", subtype: "message_changed", channel: "C0WEBSITE", bot_id: "B0BOT", message: event }, "B0BOT")).toBeNull();
  });
});
