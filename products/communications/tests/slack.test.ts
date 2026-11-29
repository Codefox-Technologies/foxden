import { describe, expect, it } from "vitest";
import { type SlackMessage } from "@/lib/slack/block-kit";
import { directBackend } from "@/lib/slack/direct";
import { planSlack, type PlanInput } from "@/lib/slack/plan";
import { escapeSlack, type NoticeEvent, type NoticeView, renderTestNotice, renderWebhookNotice } from "@/lib/slack/render";
import { isSlackWebhookUrl, WEBHOOK_URL_HINT } from "@/lib/slack/secrets";

const CONVERSATION = "4f2a9c1e-0000-4000-8000-000000000001";
const SENTINEL = { name: "Zelda Sentinelname", message: "SENTINEL-MESSAGE-7731 about my account", email: "sentinel@visitor.example", subject: "SENTINEL-SUBJECT" };

function notice(overrides: Partial<NoticeView> = {}): NoticeView {
  return {
    deliveryId: "00000000-0000-4000-8000-0000000000d1",
    event: "handoff",
    content: "full",
    mention: { kind: "none", groupId: null , userId: null },
    inboxName: "Website",
    visitorName: "Sam Lee",
    quote: "Can we get a quote for 40 seats with SSO?",
    reason: "missing_evidence",
    at: new Date("2026-10-21T21:43:00Z"),
    conversationId: CONVERSATION,
    baseUrl: "https://agent.example.com",
    ...overrides,
  };
}

const all = (message: SlackMessage) => JSON.stringify(message);

describe("the webhook notice", () => {
  it("at metadata: none of a sentinel name, message, subject or email, whatever the renderer is handed", () => {
    for (const event of ["new", "handoff", "reopened"] as NoticeEvent[]) {
      const message = renderWebhookNotice(notice({ event, content: "metadata", visitorName: `${SENTINEL.name} <${SENTINEL.email}>`, quote: `${SENTINEL.subject}: ${SENTINEL.message}`, inboxName: "Website" }));
      const text = all(message);
      for (const value of Object.values(SENTINEL)) expect(text).not.toContain(value);
      expect(text).not.toContain("Zelda");
      expect(message.blocks[0]).toMatchObject({ text: { text: expect.stringContaining("*A visitor*") } });
    }
  });

  it("escapes visitor text: a typed <!here> pings nobody, and no link or group mention can be forged", () => {
    const message = renderWebhookNotice(notice({
      visitorName: "<!channel> Mallory & co",
      quote: "<!here> hello <https://evil.example|Open in Culpeo> <!subteam^S0ADMINS> > not a quote",
    }));
    const text = all(message);
    expect(text).not.toContain("<!here>");
    expect(text).not.toContain("<!channel>");
    expect(text).not.toContain("<!subteam^S0ADMINS>");
    expect(text).not.toContain("<https://evil.example");
    expect(text).toContain("&lt;!here&gt; hello &lt;https://evil.example|Open in Culpeo&gt;");
    expect(text).toContain("*&lt;!channel&gt; Mallory &amp; co*");
    expect(escapeSlack("a<b>c&d")).toBe("a&lt;b&gt;c&amp;d");
  });
});

describe("planning deliveries at the needs-people moments", () => {
  const base = (overrides: Partial<PlanInput> = {}): PlanInput => ({
    delivery: "webhook",
    conversation: { id: CONVERSATION, inboxId: "00000000-0000-4000-8000-000000000001", handledBy: "people" },
    change: { change: "visitor_message", messageId: "m1", isNew: true, reopened: false },
    ...overrides,
  });

  it("a new people-held conversation, a reopen of a people-held one, and every handoff each make one notice", () => {
    expect(planSlack(base())).toEqual([{ target: "webhook", kind: "webhook_notice", channelKey: "webhook:00000000-0000-4000-8000-000000000001", ref: { event: "new", messageId: "m1", reason: null }, dedupeKey: `webhook:thread:${CONVERSATION}` }]);
    expect(planSlack(base({ change: { change: "visitor_message", messageId: "m2", isNew: false, reopened: true } }))).toMatchObject([{ ref: { event: "reopened", messageId: "m2" }, dedupeKey: "webhook:reopened:m2" }]);
    expect(planSlack(base({ conversation: { id: CONVERSATION, inboxId: "i", handledBy: "agent" }, change: { change: "handoff", auditId: "a1", reason: "budget", messageId: null } }))).toMatchObject([{ ref: { event: "handoff", reason: "budget", auditId: "a1" }, dedupeKey: "webhook:handoff:a1" }]);
  });

  it("nothing while the agent holds it, for an ordinary follow-up, or with delivery off", () => {
    expect(planSlack(base({ conversation: { id: CONVERSATION, inboxId: "i", handledBy: "agent" } }))).toEqual([]);
    expect(planSlack(base({ change: { change: "visitor_message", messageId: "m3", isNew: false, reopened: false } }))).toEqual([]);
    expect(planSlack(base({ delivery: "off" }))).toEqual([]);
    expect(planSlack(base({ delivery: "off", change: { change: "handoff", auditId: "a2", reason: "guard", messageId: null } }))).toEqual([]);
  });
});

describe("webhook URLs and Slack's answers", () => {
  it("accepts only an app webhook on hooks.slack.com, and shows none of it back", () => {
    expect(isSlackWebhookUrl("https://hooks.slack.com/services/T0123ABCD/B0456EFGH/abcdefghijklmnopqrstuvwx")).toBe(true);
    for (const url of [
      "http://hooks.slack.com/services/T0123ABCD/B0456EFGH/abcdefghijklmnopqrstuvwx",
      "https://hooks.slack.com.evil.example/services/T0123ABCD/B0456EFGH/abcdefghijklmnopqrstuvwx",
      "https://hooks.slack.com/workflows/T0123ABCD/B0456EFGH/abcdefghijklmnopqrstuvwx",
      "https://hooks.slack.com/services/T0123ABCD/B0456EFGH/abc?x=1",
      "https://example.com/hook",
    ]) expect(isSlackWebhookUrl(url), url).toBe(false);
    expect(WEBHOOK_URL_HINT).toBe("https://hooks.slack.com/services/T…/B…/••••");
  });

  it("a timeout is an uncertain send, a dead connection a plain retry, and neither keeps fetch's message", async () => {
    const message = renderTestNotice({ deliveryId: "d", mention: { kind: "none", groupId: null , userId: null }, inboxName: "Website", at: new Date(), baseUrl: "https://agent.example.com" });
    const timeout = directBackend((async () => { throw Object.assign(new Error("https://hooks.slack.com/services/T/B/secret timed out"), { name: "TimeoutError" }); }) as typeof fetch);
    expect(await timeout.postWebhook("https://hooks.slack.com/services/T/B/secret", message)).toEqual({ kind: "retry", code: "ambiguous" });
    const refused = directBackend((async () => { throw new TypeError("fetch failed"); }) as typeof fetch);
    expect(await refused.postWebhook("https://hooks.slack.com/services/T/B/secret", message)).toEqual({ kind: "retry", code: "network" });
    const redirect = directBackend((async () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example" } })) as typeof fetch);
    expect(await redirect.postWebhook("https://hooks.slack.com/services/T/B/secret", message)).toEqual({ kind: "refused", code: "http_302" });
  });
});
