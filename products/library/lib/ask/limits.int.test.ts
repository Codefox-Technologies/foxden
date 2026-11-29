import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AI_OFF } from "@/lib/ai/mode";
import { parseEnv } from "@/lib/config/env";
import { askAnswers } from "@/lib/db/schema";
import { db, page } from "@/lib/links/test-fixtures";
import { readCounters, resetCounters } from "@/lib/ops/counters";
import { setAskOn } from "@/lib/suite/settings";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { ask } from "./answer";
import { askOffered, ASK_FAILURE_WORDS, ASK_WORDS } from "./limits";
import { defaultReply, fakeGateway, type FakeGateway, type GatewayReply } from "./test-gateway";

/**
 * When Ask is offered and what it says when it cannot answer (design §13.2, phase 4): Admin's 429, the gateway not
 * reachable, AI off (the box is not drawn, and nothing is asked), Ask switched off for the organisation, and one
 * person's per-minute rate, counted with asks still in flight. Then a model call that fails some other way
 * (lib/ai/complete.ts): a cut-off or empty answer asked once more, and each failure said as what it was.
 */

type Person = Awaited<ReturnType<typeof seedPerson>>;
let ada: Person;
const QUESTION = "What is our refund policy?";

beforeAll(async () => {
  const org = await seedOrg();
  ada = await seedPerson(org, { role: "admin", name: "Ada" });
  const team = await seedSpace(org, { name: "Handbook", visibility: "org", members: [[ada.id, "manage"]] });
  await page(ada, team.id, "Refund policy", "Customers may ask for a refund within thirty days.\n");
});
beforeEach(() => resetCounters());

const rows = async (id: string) => (await db().select().from(askAnswers).where(eq(askAnswers.id, id)))[0];
const lastRow = async () => (await db().select().from(askAnswers).where(eq(askAnswers.askerId, ada.id))).sort((a, b) => +a.askedAt - +b.askedAt).at(-1)!;

describe("Ask's limits", () => {
  it("Admin's 429 says the limit is reached and that the Owner sets it in Foxden Admin", async () => {
    const gw = fakeGateway(() => ({ status: 429, body: { error: "daily_call_limit_exceeded" } }));
    const r = await ask(db(), ada, { question: QUESTION }, { env: gw.env({ LIBRARY_ASK_PER_MINUTE: "100" }), fetchImpl: gw.fetchImpl });
    expect(r).toEqual({ type: "refused", reason: "limited", failure: "limited", message: "Ask has reached its limit for today; the Owner sets it in Foxden Admin." });
    expect(gw.calls).toHaveLength(1);
    expect(await lastRow()).toMatchObject({ outcome: "limited", tiers: ["best"] });
    expect(readCounters()["ask.limited"]).toBe(1);
  });

  it("a gateway that cannot be reached says so, in Library's words, never the error's", async () => {
    const e = fakeGateway().env({ LIBRARY_ASK_PER_MINUTE: "100" });
    const down = (async () => {
      throw new TypeError("fetch failed: connect ECONNREFUSED 10.0.0.9:443");
    }) as unknown as typeof fetch;
    const r = await ask(db(), ada, { question: QUESTION }, { env: e, fetchImpl: down });
    expect(r).toEqual({ type: "refused", reason: "unavailable", failure: "unreachable", message: ASK_WORDS.unavailable });
    expect(await lastRow()).toMatchObject({ outcome: "unavailable" });
    // A 503 from Admin is the same: not reachable, not a limit, and not asked again.
    const busy = fakeGateway(() => ({ status: 503, body: { error: "provider_not_configured" } }));
    expect(await ask(db(), ada, { question: QUESTION }, { env: busy.env({ LIBRARY_ASK_PER_MINUTE: "100" }), fetchImpl: busy.fetchImpl })).toMatchObject({ reason: "unavailable", failure: "unreachable" });
    expect(busy.calls).toHaveLength(1);
    expect(readCounters()["ask.unavailable"]).toBe(2);
  });

  it("AI off hides the box and asks nothing; so does Ask switched off for the organisation", async () => {
    const off = parseEnv({ DATABASE_URL: "postgres://x/library_test", BASE_URL: "http://127.0.0.1:3480", APP_SECRET: "a-secret-of-at-least-thirty-two-characters" });
    expect(await askOffered(db(), ada.organisationId, off)).toBe(false);
    const gw = fakeGateway();
    expect(await askOffered(db(), ada.organisationId, gw.env(), { fetchImpl: gw.fetchImpl })).toBe(true);
    expect(await ask(db(), ada, { question: QUESTION }, { env: off, fetchImpl: gw.fetchImpl })).toMatchObject({ type: "refused", reason: "ai-off", message: AI_OFF });

    await setAskOn(db(), ada, false);
    try {
      expect(await askOffered(db(), ada.organisationId, gw.env(), { fetchImpl: gw.fetchImpl })).toBe(false);
      expect(await ask(db(), ada, { question: QUESTION }, { env: gw.env(), fetchImpl: gw.fetchImpl })).toEqual({ type: "refused", reason: "switched-off", message: ASK_WORDS.switchedOff });
    } finally {
      await setAskOn(db(), ada, true);
    }
    expect(gw.calls).toEqual([]);
  });

  it("one person's per-minute rate refuses before anything is sent, counting asks still in flight", async () => {
    const bea = await seedPerson({ id: ada.organisationId, domain: "" }, { name: "Bea" });
    const gw = fakeGateway();
    const deps = { env: gw.env({ LIBRARY_ASK_PER_MINUTE: "2" }), fetchImpl: gw.fetchImpl };
    const results = await Promise.all(Array.from({ length: 4 }, () => ask(db(), bea, { question: QUESTION }, deps)));
    expect(results.filter((r) => r.type === "refused" && r.reason === "too-many")).toHaveLength(2);
    expect(results.find((r) => r.type === "refused")).toEqual({ type: "refused", reason: "too-many", message: "You can ask 2 questions a minute. Wait a moment, then ask again." });
    expect(gw.calls).toHaveLength(2);
    expect(readCounters()["ask.limited"]).toBe(2);
    // Someone else's rate is their own.
    const cal = await seedPerson({ id: ada.organisationId, domain: "" }, { name: "Cal" });
    expect((await ask(db(), cal, { question: QUESTION }, deps)).type).toBe("answer");
    const answered = results.find((r) => r.type === "answer") as { answerId: string };
    expect(await rows(answered.answerId)).toMatchObject({ askerId: bea.id, outcome: "answered" });
  });
});

/** Admin's answer when the model stopped at the ceiling: a 2xx, the text cut, and every output token spent. */
const cutOff = (outputTokens: number): GatewayReply => ({
  status: 200,
  body: { v: 2, text: '{"claims": [{"te', provider: "admin", model: "fake-model", usage: { inputTokens: 100, outputTokens, cacheWriteTokens: 0, cacheReadTokens: 0 }, latencyMs: 7, truncated: true },
});
/** Admin's own answer when its model spent the whole ceiling thinking and wrote no text. */
const EMPTY: GatewayReply = { status: 502, body: { error: "anthropic_empty_response" } };
/** A gateway that gives these answers, one per call, and then answers as usual. */
const answers = (replies: GatewayReply[]) => fakeGateway((call) => replies.shift() ?? { reply: defaultReply(call) });
const sent = (gw: FakeGateway) => gw.calls.map((c) => JSON.parse(c.raw) as { tier: string; maxTokens: number; effort?: string });
const asked = async (gw: FakeGateway, earlier?: string[]) => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const result = await ask(db(), ada, { question: QUESTION, earlier }, { env: gw.env({ LIBRARY_ASK_PER_MINUTE: "100" }), fetchImpl: gw.fetchImpl });
    return { result, logged: warn.mock.calls.map((c) => String(c[0])) };
  } finally {
    warn.mockRestore();
  }
};

describe("a model call that fails another way", () => {
  it("a cut-off answer is asked once more with twice the ceiling, at low effort, and answers; both calls are counted", async () => {
    const gw = answers([cutOff(4000)]);
    const { result, logged } = await asked(gw);
    expect(result.type).toBe("answer");
    // The default ceiling, then twice it; low effort through the gateway.
    expect(sent(gw)).toMatchObject([{ tier: "best", maxTokens: 4000, effort: "low" }, { tier: "best", maxTokens: 8000, effort: "low" }]);
    expect(logged).toEqual([expect.stringMatching(/^\[ask\] answer ans_\S+: model call failed \(cut-off, admin_output_truncated, at most 4000 tokens\); asking again with 8000$/)]);
    const row = await lastRow();
    expect(row).toMatchObject({ outcome: "answered", tiers: ["best"] });
    expect(row.outputTokens).toBeGreaterThan(4000);
  });

  it("cut off twice, it says the answer was cut off and to ask a narrower question", async () => {
    const gw = answers([cutOff(4000), cutOff(8000)]);
    const { result } = await asked(gw);
    expect(result).toEqual({ type: "refused", reason: "unavailable", failure: "cut-off", message: "The answer was cut off before it was finished. Try a narrower question." });
    expect(sent(gw).map((c) => c.maxTokens)).toEqual([4000, 8000]);
    expect(await lastRow()).toMatchObject({ outcome: "unavailable", tiers: ["best"], outputTokens: 12_000 });
    expect(readCounters()["ask.unavailable"]).toBe(1);
  });

  it("an empty answer is asked once more; empty again, it says the AI answered with nothing", async () => {
    const gw = answers([EMPTY, EMPTY]);
    const { result } = await asked(gw);
    expect(result).toEqual({ type: "refused", reason: "unavailable", failure: "empty", message: ASK_FAILURE_WORDS.empty });
    expect(sent(gw).map((c) => c.maxTokens)).toEqual([4000, 8000]);
    // Admin's 502 reports no tokens, so none are invented.
    expect(await lastRow()).toMatchObject({ outcome: "unavailable", outputTokens: 0 });
  });

  it("an answer not in the shape asked for, and a model that declines, are not asked again, and each says which", async () => {
    for (const [reply, failure] of [
      [{ reply: "No JSON here, sorry." }, "wrong-shape"],
      [{ status: 422, body: { error: "anthropic_refusal" } }, "refused"],
    ] as const) {
      const gw = answers([reply]);
      expect((await asked(gw)).result).toEqual({ type: "refused", reason: "unavailable", failure, message: ASK_FAILURE_WORDS[failure] });
      expect(gw.calls).toHaveLength(1);
    }
  });

  it("a follow-up's search is asked again the same way, at twice its own ceiling", async () => {
    const gw = answers([cutOff(200)]);
    const { result } = await asked(gw, ["Who handles refunds?"]);
    expect(result.type).toBe("answer");
    expect(sent(gw)).toMatchObject([{ tier: "fast", maxTokens: 200, effort: "low" }, { tier: "fast", maxTokens: 400, effort: "low" }, { tier: "best", maxTokens: 4000 }]);
    expect(await lastRow()).toMatchObject({ outcome: "answered", followUp: true, tiers: ["fast", "best"] });
  });
});
