import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { AI_OFF } from "@/lib/ai/mode";
import { fakeGateway, type GatewayReply } from "@/lib/ask/test-gateway";
import { parseEnv } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { brainItems, brainRuns, spaces, versions } from "@/lib/db/schema";
import { createDocPage } from "@/lib/mcp/save";
import { seedDocPage } from "@/lib/test/factories";
import { purgeAsSystem } from "@/lib/write/purge";
import { brainModel } from "./ai";
import { buildPayload, DATA_RULE } from "./context";
import { brainIdentity } from "./identity";
import { beginRun, finishRun, listRuns, recordItem, RunStopped, type Run } from "./runs";

/**
 * The run log, the door to the model and the payload guard (B1), against a stand-in for Admin's gateway: no real
 * model is ever called.
 */

const db = () => getDb();
const STANDALONE = parseEnv({ DATABASE_URL: process.env.DATABASE_URL ?? "postgres://x/library_test", BASE_URL: "http://127.0.0.1:3480", APP_SECRET: "a-secret-of-at-least-thirty-two-characters" });
const allow = async () => ({ allow: true, wouldDeny: false, reason: null });

async function world() {
  const s = await seedDocPage();
  const id = await brainIdentity(db(), s.organisationId, { env: STANDALONE, decide: allow });
  if (!id.ok) throw new Error("no identity");
  const doc = async (title: string, markdown: string) => {
    const made = await createDocPage({ actor: { id: s.userId, kind: "person" }, viewer: { id: s.userId, organisationId: s.organisationId, role: "admin" }, spaceId: s.spaceId, parentId: null, title, markdown, idempotencyKey: `seed:${title}`, mcpSessionId: `mcs_seed${title}` });
    if (!made.ok) throw new Error(made.reason);
    return made.pageId;
  };
  return { ...s, id, doc };
}

const run = async (w: Awaited<ReturnType<typeof world>>, slot: string, cap?: number): Promise<Run> =>
  (await beginRun(db(), { organisationId: w.organisationId, capability: "garden", slot, actorId: w.id.userId, cap }))!;

const row = async (r: Run) => (await db().select().from(brainRuns).where(eq(brainRuns.id, r.id)))[0];

/** A gateway that gives these answers, one per call. */
const answers = (replies: GatewayReply[]) => fakeGateway(() => replies.shift() ?? { status: 500, body: { error: "no_more_answers" } });

/** Admin's answer when the model stopped at the ceiling: a 2xx, the text cut, and every output token spent. */
const cutOff = (outputTokens: number): GatewayReply => ({
  status: 200,
  body: { v: 2, text: '{"ok": tr', provider: "admin", model: "claude-sonnet-5", usage: { inputTokens: 100, outputTokens, cacheWriteTokens: 0, cacheReadTokens: 0 }, latencyMs: 7, truncated: true },
});

const CHECK = { name: "check", schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false } };

describe("the run log", () => {
  it("a slot runs once, with two workers at once and after it finished; a failed one is taken over under its id", async () => {
    const w = await world();
    const [a, b] = await Promise.all([run(w, "week-45"), run(w, "week-45")]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const first = (a ?? b)!;
    await finishRun(db(), first, "failed", "unavailable");
    const again = await run(w, "week-45");
    expect(again?.id).toBe(first.id);
    await finishRun(db(), again!, "done");
    expect(await run(w, "week-45")).toBeNull();
  });

  it("lists what a run made, and names only what the manager may open", async () => {
    const w = await world();
    const r = await run(w, "list-1");
    await recordItem(db(), r, { kind: "version", pageId: w.pageId, spaceId: w.spaceId, content: "said" });
    await finishRun(db(), r, "done");
    const [view] = await listRuns(db(), { id: w.userId, organisationId: w.organisationId, role: "admin" }, { runId: r.id });
    expect(view).toMatchObject({ id: r.id, capability: "garden", status: "done", made: [{ kind: "version", pageId: w.pageId, title: "Test page" }] });
    // Narrowed so the admin no longer reads it: counted, never named.
    await db().update(spaces).set({ visibility: "private" }).where(eq(spaces.id, w.spaceId));
    await db().execute(sql`DELETE FROM space_members WHERE space_id = ${w.spaceId}`);
    const [hidden] = await listRuns(db(), { id: w.userId, organisationId: w.organisationId, role: "admin" }, { runId: r.id });
    expect(hidden!.made).toEqual([{ kind: "version", pageId: null, title: null, versionId: null, proposalId: null }]);
  });
});

describe("the door to the model", () => {
  it("with AI off, nothing is called and it says so", async () => {
    const w = await world();
    const r = await run(w, "off-1");
    const gateway = fakeGateway();
    const model = brainModel(db(), r, { env: STANDALONE, fetchImpl: gateway.fetchImpl });
    expect(model).toMatchObject({ available: false, offWords: AI_OFF });
    const { payload } = await buildPayload(db(), r, w.id.viewer, { tier: "fast", instructions: "Say hello.", pageIds: [w.pageId], maxTokens: 50 });
    await expect(model.complete(payload)).rejects.toMatchObject({ reason: "ai-off" });
    expect(gateway.calls).toHaveLength(0);
  });

  it("names the identity on every call, records what it took, and stops at the run's cap", async () => {
    const w = await world();
    const page = await w.doc("Plan", "The plan is to ship on Friday.\n");
    const r = await run(w, "cap-1", 2);
    const gateway = fakeGateway(() => ({ reply: { ok: true } }));
    const model = brainModel(db(), r, { env: gateway.env(), fetchImpl: gateway.fetchImpl });
    const { payload } = await buildPayload(db(), r, w.id.viewer, { tier: "fast", instructions: "Check the plan.", pageIds: [page], maxTokens: 50 });
    await model.complete(payload);
    await recordItem(db(), r, { kind: "comment", pageId: page });
    await expect(model.complete(payload)).rejects.toBeInstanceOf(RunStopped);
    expect(gateway.calls).toHaveLength(1);
    expect(gateway.calls[0]).toMatchObject({ tier: "fast", externalUserId: w.id.userId });
    expect(gateway.calls[0]!.system).toContain(DATA_RULE);
    const [row] = await db().select().from(brainRuns).where(eq(brainRuns.id, r.id));
    expect(row).toMatchObject({ aiCalls: 1, made: 1 });
    expect(row!.inputTokens).toBeGreaterThan(0);
  });

  it("Admin's limit stops the run once, with no retry", async () => {
    const w = await world();
    const r = await run(w, "limit-1");
    const gateway = fakeGateway(() => ({ status: 429, body: { error: "daily_call_limit_exceeded" } }));
    const model = brainModel(db(), r, { env: gateway.env(), fetchImpl: gateway.fetchImpl });
    const { payload } = await buildPayload(db(), r, w.id.viewer, { tier: "best", instructions: "Draft.", pageIds: [w.pageId], maxTokens: 50 });
    await expect(model.complete(payload)).rejects.toMatchObject({ reason: "limited" });
    expect(gateway.calls).toHaveLength(1);
    expect(await row(r)).toMatchObject({ aiCalls: 1, aiFailure: "limited" });
  });

  it("a cut-off answer is asked once more with twice the ceiling, as a step, keeping the tokens the gateway reported for both", async () => {
    const w = await world();
    const r = await run(w, "cut-1");
    const gateway = answers([cutOff(2000), { reply: { ok: true } }]);
    const model = brainModel(db(), r, { env: gateway.env(), fetchImpl: gateway.fetchImpl });
    const { payload } = await buildPayload(db(), r, w.id.viewer, { tier: "best", instructions: "Check.", pageIds: [w.pageId], maxTokens: 2000 });
    expect(JSON.parse(await model.complete(payload, { schema: CHECK }))).toEqual({ ok: true });
    // Low effort through the gateway: a model that thinks spends the ceiling on thinking first.
    expect(gateway.calls.map((c) => JSON.parse(c.raw))).toMatchObject([{ maxTokens: 2000, effort: "low" }, { maxTokens: 4000, effort: "low" }]);
    // A call that answers clears the failure before it.
    expect(await row(r)).toMatchObject({ aiCalls: 2, outputTokens: 2000 + JSON.stringify({ ok: true }).length, aiFailure: null });
  });

  it("cut off twice, the run stops, logs the code and says the answer was cut off", async () => {
    const w = await world();
    const r = await run(w, "cut-2");
    const gateway = answers([cutOff(2000), cutOff(4000)]);
    const model = brainModel(db(), r, { env: gateway.env(), fetchImpl: gateway.fetchImpl });
    const { payload } = await buildPayload(db(), r, w.id.viewer, { tier: "best", instructions: "Check.", pageIds: [w.pageId], maxTokens: 2000 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const stopped = await model.complete(payload, { schema: CHECK }).catch((e: unknown) => e);
      expect(stopped).toMatchObject({ reason: "unavailable" });
      await finishRun(db(), r, "stopped", (stopped as RunStopped).reason);
      expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining("cut-off, admin_output_truncated"), expect.stringContaining("cut-off, admin_output_truncated")]);
    } finally {
      warn.mockRestore();
    }
    expect(gateway.calls).toHaveLength(2);
    expect(await row(r)).toMatchObject({ aiCalls: 2, outputTokens: 6000, aiFailure: "cut-off" });
    const [view] = await listRuns(db(), { id: w.userId, organisationId: w.organisationId, role: "admin" }, { runId: r.id });
    expect(view).toMatchObject({ status: "stopped", reason: "unavailable", aiFailure: "cut-off" });
  });

  it("an empty answer is asked once more; empty again, the run says the model answered with nothing", async () => {
    const w = await world();
    const r = await run(w, "empty-1");
    // Admin's own answer when its model spent the whole ceiling thinking and wrote no text.
    const empty = { status: 502, body: { error: "anthropic_empty_response" } };
    const gateway = answers([empty, empty]);
    const model = brainModel(db(), r, { env: gateway.env(), fetchImpl: gateway.fetchImpl });
    const { payload } = await buildPayload(db(), r, w.id.viewer, { tier: "best", instructions: "Check.", pageIds: [w.pageId], maxTokens: 1000 });
    await expect(model.complete(payload, { schema: CHECK })).rejects.toMatchObject({ reason: "unavailable" });
    expect(gateway.calls.map((c) => JSON.parse(c.raw).maxTokens)).toEqual([1000, 2000]);
    // Admin's 502 reports no tokens, so none are invented.
    expect(await row(r)).toMatchObject({ aiCalls: 2, outputTokens: 0, aiFailure: "empty" });
  });

  it("empty at medium effort, it is asked once more at low effort, and answers", async () => {
    const w = await world();
    const r = await run(w, "empty-medium");
    // A space's first overview, asked at medium effort, came back empty at the ceiling every day: all of it thinking.
    const gateway = answers([{ status: 502, body: { error: "anthropic_empty_response" } }, { reply: { ok: true } }]);
    const model = brainModel(db(), r, { env: gateway.env(), fetchImpl: gateway.fetchImpl });
    const { payload } = await buildPayload(db(), r, w.id.viewer, { tier: "best", instructions: "Check.", pageIds: [w.pageId], maxTokens: 1000 });
    expect(JSON.parse(await model.complete(payload, { schema: CHECK, effort: "medium" }))).toEqual({ ok: true });
    expect(gateway.calls.map((c) => JSON.parse(c.raw))).toMatchObject([{ maxTokens: 1000, effort: "medium" }, { maxTokens: 2000, effort: "low" }]);
    expect(await row(r)).toMatchObject({ aiCalls: 2, aiFailure: null });
  });

  it("the retry is a step: at the run's cap it stops there, still saying the answer was cut off", async () => {
    const w = await world();
    const r = await run(w, "cut-cap", 1);
    const gateway = answers([cutOff(2000)]);
    const model = brainModel(db(), r, { env: gateway.env(), fetchImpl: gateway.fetchImpl });
    const { payload } = await buildPayload(db(), r, w.id.viewer, { tier: "best", instructions: "Check.", pageIds: [w.pageId], maxTokens: 2000 });
    await expect(model.complete(payload, { schema: CHECK })).rejects.toMatchObject({ reason: "cap" });
    expect(gateway.calls).toHaveLength(1);
    expect(await row(r)).toMatchObject({ aiCalls: 1, aiFailure: "cut-off" });
  });

  it("an answer not in the shape asked for, and a gateway that cannot answer, are not asked again, and each says which", async () => {
    const w = await world();
    for (const [slot, reply, failure] of [
      ["shape-1", { reply: "No JSON here, sorry." }, "wrong-shape"],
      ["down-1", { status: 503, body: { error: "gateway_not_configured" } }, "unreachable"],
    ] as const) {
      const r = await run(w, slot);
      const gateway = answers([reply]);
      const model = brainModel(db(), r, { env: gateway.env(), fetchImpl: gateway.fetchImpl });
      const { payload } = await buildPayload(db(), r, w.id.viewer, { tier: "best", instructions: "Check.", pageIds: [w.pageId], maxTokens: 2000 });
      await expect(model.complete(payload, { schema: CHECK })).rejects.toMatchObject({ reason: "unavailable" });
      expect(gateway.calls).toHaveLength(1);
      expect(await row(r)).toMatchObject({ aiCalls: 1, aiFailure: failure });
    }
  });
});

describe("the payload guard", () => {
  it("never carries a flagged version, purged text or a page the identity lost, and records the versions it read", async () => {
    const w = await world();
    const kept = await w.doc("Kept", "Our hosting moved in March.\n\nThe old host was Northwind Cloud.\n");
    const flagged = await w.doc("Flagged", "The key is here.\n");
    await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL library.purge = 'on'`);
      await tx.update(versions).set({ credentialFlagged: true }).where(eq(versions.pageId, flagged));
    });
    const purged = await purgeAsSystem({ actorId: w.id.userId, organisationId: w.organisationId, pageId: kept, text: "The old host was Northwind Cloud.", versions: [1], reason: "source-redacted" });
    expect(purged.ok).toBe(true);
    const r = await run(w, "guard-1");
    // Lost between finding and building: the space narrowed so the identity reads it no more.
    const lost = await w.doc("Lost", "Moved elsewhere.\n");
    await db().update(spaces).set({ visibility: "private" }).where(eq(spaces.id, w.spaceId));
    const gone = await buildPayload(db(), r, w.id.viewer, { tier: "fast", instructions: "Read.", pageIds: [kept, flagged, lost], maxTokens: 50 });
    expect(gone.payload.user).toBe("");
    expect(gone.left.map((l) => l.why)).toEqual(["unreadable", "unreadable", "unreadable"]);
    await db().update(spaces).set({ visibility: "org" }).where(eq(spaces.id, w.spaceId));

    const { payload, left } = await buildPayload(db(), r, w.id.viewer, { tier: "fast", instructions: "Read.", pageIds: [kept, flagged, lost], maxTokens: 50 });
    expect(payload.user).toContain("Our hosting moved in March.");
    expect(payload.user).not.toContain("Northwind Cloud");
    expect(payload.user).not.toContain("The key is here.");
    expect(left).toEqual([{ pageId: flagged, why: "flagged" }]);
    const [row] = await db().select({ read: brainRuns.readVersionIds }).from(brainRuns).where(eq(brainRuns.id, r.id));
    const sent = await db().select({ id: versions.id }).from(versions).where(and(eq(versions.pageId, kept)));
    expect(row!.read.length).toBe(2);
    expect(row!.read).toEqual(expect.arrayContaining(sent.map((v) => v.id)));
    expect(await db().select().from(brainItems).where(eq(brainItems.runId, r.id))).toEqual([]);
  });
});
