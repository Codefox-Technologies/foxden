import { describe, expect, it } from "vitest";
import { clickRefusal, type ClickState } from "@/lib/slack/click";
import { clickOf } from "@/lib/slack/inbound";
import type { CardButton, SlackClickAction } from "@/lib/slack/plan";
import { cardButtons, type CardView } from "@/lib/slack/render";

/**
 * Slice 4: the card's buttons.
 *
 * Two tables and one parser, all pure. The tables are §5.4's button rules, written once forwards (which buttons a
 * card draws) and once backwards (why a press no longer applies); the parser is what decides whether a payload
 * Slack signed is one of our own cards talking.
 */

const CONVERSATION = "4f2a9c1e-0000-4000-8000-000000000001";
const DELIVERY = "00000000-0000-4000-8000-0000000000d1";
const AT = new Date("2026-10-21T21:43:00Z");
const BASE = "https://agent.example.com";
const CHANNEL = "C0WEBSITE";
const CARD_TS = "1761000000.000100";

function card(overrides: Partial<CardView> = {}): CardView {
  return {
    deliveryId: DELIVERY, content: "full", mention: null, inboxName: "Website", visitorName: "Sam Lee",
    quote: "Can we get a quote for 40 seats with SSO?", needsPeople: true, holder: { kind: "waiting", since: AT },
    reason: "missing_evidence", activity: null, summary: null, agentHolds: false, canReturnToAgent: false,
    conversationId: CONVERSATION, baseUrl: BASE, ...overrides,
  };
}

/** A `block_actions` payload in the shape Slack posts to the interactivity URL (Appendix A §4). */
function payload(overrides: Record<string, unknown> = {}, action: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "block_actions",
    team: { id: "T0FAKETEAM", domain: "codefox" },
    user: { id: "U0ANA", name: "ana" },
    api_app_id: "A0FAKEAPP",
    container: { type: "message", message_ts: CARD_TS, channel_id: CHANNEL, is_ephemeral: false },
    channel: { id: CHANNEL, name: "culpeo-website" },
    message: { type: "message", ts: CARD_TS, bot_id: "B0FAKEBOT" },
    response_url: "https://hooks.slack.com/actions/T0FAKETEAM/B0FAKEACT/8kDeadBeef",
    actions: [{ type: "button", action_id: "culpeo.resolve", block_id: "cf:x", value: CONVERSATION, action_ts: "1761000100.000200", ...action }],
    ...overrides,
  };
}

describe("reading a click Slack sent (spec §5.4's Clicks)", () => {
  it("keeps the action, the conversation it names, the card it was pressed on and who pressed it", () => {
    expect(clickOf(payload())).toEqual({
      action: "resolve", conversationId: CONVERSATION, channel: CHANNEL, ts: CARD_TS, threadTs: null,
      slackUserId: "U0ANA", responseUrl: "https://hooks.slack.com/actions/T0FAKETEAM/B0FAKEACT/8kDeadBeef",
      actionTs: "1761000100.000200",
    });
    // Pressed on a message inside the thread (a refusal's Assign to me): the parent is what maps to a conversation.
    const inThread = clickOf(payload({ message: { ts: "1761000300.000400", thread_ts: CARD_TS } }, { action_id: "culpeo.assign_me" }));
    expect(inThread).toMatchObject({ action: "assign_me", ts: "1761000300.000400", threadTs: CARD_TS });
  });

  it("keeps nothing from a payload that is not one of our cards talking", () => {
    expect(clickOf(payload({ type: "view_submission" }))).toBeNull();
    expect(clickOf(payload({ actions: [] }))).toBeNull();
    // Open in Culpeo is a link: Slack posts a payload for it and there is nothing to apply.
    expect(clickOf(payload({}, { action_id: "culpeo.open", value: undefined, url: `${BASE}/inbox` }))).toBeNull();
    expect(clickOf(payload({}, { action_id: "someone.else.resolve" }))).toBeNull();
    expect(clickOf(undefined)).toBeNull();
    // A value that is not a conversation id, a channel or a stamp Slack would not send: nothing is guessed.
    expect(clickOf(payload({}, { value: "not-a-uuid" }))).toBeNull();
    expect(clickOf(payload({ channel: { id: "nope" }, container: {} }))).toBeNull();
    expect(clickOf(payload({ message: {}, container: { message_ts: "yesterday" } }))).toBeNull();
    expect(clickOf(payload({ user: { id: "bogus" } }))).toBeNull();
  });

  it("refuses a response_url pointing anywhere but Slack, so a crafted payload cannot aim Culpeo at another host", () => {
    const hostile = [
      "https://hooks.slack.com.evil.test/actions/T0/B0/secret",
      "http://hooks.slack.com/actions/T0/B0/secret",
      "https://evil.test/actions/T0FAKETEAM/B0FAKEACT/8kDeadBeef",
      "https://hooks.slack.com/actions/../../services/T0/B0/x\n",
      "file:///etc/passwd",
      "https://169.254.169.254/actions/T0/B0/latest",
    ];
    for (const response_url of hostile) {
      // The press is still genuine — Slack signed it — so it is kept and applied; only the answer is dropped.
      expect(clickOf(payload({ response_url }))).toMatchObject({ action: "resolve", responseUrl: null });
    }
    expect(clickOf(payload({ response_url: undefined }))?.responseUrl).toBeNull();
  });
});

describe("whether a press still means anything (spec §5.4)", () => {
  const state = (overrides: Partial<ClickState> = {}): ClickState => ({
    resolved: false, agentHolds: false, canReturnToAgent: true, mine: false, ...overrides,
  });

  it("making a conversation yours applies whoever holds it, and is refused only when it is already yours", () => {
    for (const action of ["take_over", "assign_me"] as const) {
      expect(clickRefusal(action, state({ agentHolds: true }))).toBeNull();
      // Taking it from a colleague is what Assign to me is for (§6.7 offers it for exactly that).
      expect(clickRefusal(action, state({ agentHolds: false }))).toBeNull();
      expect(clickRefusal(action, state({ mine: true }))).toBe("mine");
    }
  });

  it("Resolve twice resolves once; the second press says so instead of writing again", () => {
    expect(clickRefusal("resolve", state())).toBeNull();
    expect(clickRefusal("resolve", state({ resolved: true }))).toBe("resolved");
  });

  it("Return to agent is refused where the card would not have drawn it", () => {
    expect(clickRefusal("return_to_agent", state())).toBeNull();
    expect(clickRefusal("return_to_agent", state({ agentHolds: true }))).toBe("with_agent");
    expect(clickRefusal("return_to_agent", state({ canReturnToAgent: false }))).toBe("not_auto");
    expect(clickRefusal("return_to_agent", state({ resolved: true }))).toBe("not_auto");
  });

  /**
   * The two tables are written in opposite directions, so this is what keeps them one rule: a button a card no
   * longer draws must have a reason the clicker can read, and one it does draw must have none.
   *
   * Take over and Assign to me are excluded because they are one intent with two labels: a card draws whichever
   * matches who holds the conversation, and either press is valid (above).
   */
  it("a button the card no longer draws is refused, and one it draws is not", () => {
    const pair: CardButton[] = ["take_over", "assign_me"];
    for (const resolved of [true, false]) {
      for (const agentHolds of [true, false]) {
        for (const canReturnToAgent of [true, false]) {
          const drawn = cardButtons({ resolved, agentHolds, canReturnToAgent });
          for (const action of ["return_to_agent", "resolve"] as SlackClickAction[]) {
            const refusal = clickRefusal(action, { resolved, agentHolds, canReturnToAgent, mine: false });
            expect([action, drawn.includes(action), refusal === null]).toEqual([action, drawn.includes(action), drawn.includes(action)]);
          }
          expect(drawn.filter((button) => pair.includes(button))).toHaveLength(1);
        }
      }
    }
  });
});
