import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, sql } from "@/lib/db/client";
import { callEvents, interactions, mediaSessions } from "@/lib/db/schema/engine";
import { commands, operations } from "@/lib/db/schema/executor";
import { queueVisits, worklistItems } from "@/lib/db/schema/never-stranded";
import { numbers } from "@/lib/db/schema/scope";
import { listOffers } from "@/lib/agent/session";
import { lookUp, lookupContext } from "@/lib/executor/reconcile";
import { persistDelivery } from "@/lib/inbox/persist";
import { account, callFixture, e } from "@/lib/test/calls";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { menuService } from "@/lib/worker/service";
import { applyPendingRecordingStatuses } from "./recording";
import { renderInboundDocument, renderMenuDocument } from "@/lib/driver/twilio/render";
import { rm } from "node:fs/promises";
import { numberPrompts, prompts } from "@/lib/db/schema/prompts";
import { uploadAudio } from "@/lib/prompts/audio";
import { audioFile } from "@/lib/prompts/files";
import { synthWav } from "@/lib/recording/wav";

const CUSTOMER = "CA" + "1".repeat(32);
let f: Awaited<ReturnType<typeof callFixture>>;
const menu = { prompt: "For sales press 1. To leave a message press 2.", options: [
  { digit: "1", label: "Sales", target: { kind: "queue" } }, { digit: "2", label: "Message", target: { kind: "voicemail" } }] };
const verified = () => verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form");
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(r => r.payload);

async function setTemplate(template: string, settings: Record<string, unknown>) {
  await db.update(numbers).set({ menuTemplate: template, menuSettings: settings }).where(eq(numbers.id, "num_calls"));
}
/** Twilio posting the Gather's action: the digits (or none) the caller pressed. */
async function choose(digits: string | null, callSid = CUSTOMER) {
  const fields: Record<string, string> = { AccountSid: account, CallSid: callSid };
  if (digits !== null) fields.Digits = digits;
  const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:menu", stableKey: null, signatureVerified: true,
    verification: verified(), receivedAt: new Date(), rawBody: Buffer.from(new URLSearchParams(fields).toString()),
    contentType: "application/x-www-form-urlencoded", url: `${e.BASE_URL}/api/voice/menu`, headers: {}, idempotencyToken: null });
  const service = menuService(f.worker.engine, f.worker.executor, { baseUrl: e.BASE_URL, accountSid: account, planSecret: e.APP_SECRET });
  return f.worker.gate.run(() => service(r.inboxId));
}
async function menuCall() {
  const reply = await f.incoming(CUSTOMER);
  if (reply.status !== "menu") throw new Error(`expected the menu, got ${reply.status}`);
  return reply;
}

describe("0013 menu templates", () => {
  beforeEach(async () => { f = await callFixture(); });

  it("answers with the committed Gather and nothing else: no room, no visit, one submitted menu command", async () => {
    await setTemplate("menu", menu);
    const reply = await menuCall();
    const doc = renderMenuDocument(reply.plan);
    expect(doc).toContain(`action="${e.BASE_URL}/api/voice/menu"`);
    expect(doc).toContain("timeout=\"5\"");
    expect(await db.select().from(mediaSessions)).toEqual([]);
    expect(await db.select().from(queueVisits)).toEqual([]);
    const [cmd] = await db.select().from(commands);
    expect(cmd).toMatchObject({ state: "submitted", effectClass: "irreversible-external", desiredEffect: expect.objectContaining({ kind: "menu.answer" }) });
    expect((await events("inbound.plan_committed"))[0]).toMatchObject({ treatment: "menu", template: "menu", numberId: "num_calls" });
  });

  it("digit 1 → the queue: the join is committed, the caller is offered, and the menu command is settled by the request", async () => {
    await setTemplate("menu", menu);
    const m = await menuCall();
    const reply = await choose("1");
    if (reply.status !== "planned") throw new Error(reply.status);
    expect(renderInboundDocument(reply.plan)).toContain(`>${reply.plan.mediaSessionId}</Conference>`);
    const [menuCmd] = await db.select().from(commands).where(eq(commands.id, m.commandId));
    expect(menuCmd.state).toBe("accepted");
    expect((await db.select().from(operations).where(eq(operations.id, menuCmd.operationId)))[0].state).toBe("effected");
    expect(await events("menu.chosen")).toEqual([{ result: "chosen", digit: "1", target: { kind: "queue" } }]);
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "waiting", cause: "entry", queueId: expect.stringMatching(/^que_/) });
    await f.conferenceEvent({ FriendlyName: reply.plan.mediaSessionId, CallSid: CUSTOMER, ParticipantLabel: reply.plan.legId, StatusCallbackEvent: "participant-join" });
    const offers = await listOffers(f.tenantId, "usr_staff0xxxxxxxxxx");
    expect(offers).toEqual([expect.objectContaining({ interactionId: m.plan.interactionId, numberLabel: "Calls" })]);
    // OBS-24: a second request for the same call is refused, never answered again.
    expect(await choose("2")).toEqual({ status: "refused", reason: "menu_replay_unproven" });
  });

  it("no input, or an invalid digit, goes to the queue (two calls)", async () => {
    await setTemplate("menu", menu);
    await menuCall();
    expect((await choose(null)).status).toBe("planned");
    expect((await events("menu.chosen"))[0]).toMatchObject({ result: "no-input", target: { kind: "queue" } });
    const second = "CA" + "2".repeat(32);
    expect((await f.incoming(second)).status).toBe("menu");
    expect((await choose("9", second)).status).toBe("planned");
    expect((await events("menu.chosen"))[1]).toMatchObject({ result: "invalid", digit: "9", target: { kind: "queue" } });
  });

  it("digit 2 → voicemail; the message becomes a worklist voicemail with reason `menu`", async () => {
    await setTemplate("menu", menu);
    await menuCall();
    const reply = await choose("2");
    if (reply.status !== "voicemail") throw new Error(reply.status);
    expect(reply.plan.reason).toBe("menu");
    expect(reply.plan.prompt.text).toMatch(/leave a message/);
    expect(await events("menu.routed")).toEqual([expect.objectContaining({ treatment: "voicemail", treatmentReason: "menu" })]);
    // The caller leaves a message, then hangs up.
    const RE = "RE" + "4".repeat(32);
    for (const [status, extra] of [["in-progress", {}], ["completed", { RecordingDuration: "6", RecordingChannels: "1", RecordingSource: "RecordVerb" }]] as const) {
      await persistDelivery({ driver: "twilio", eventType: "recording-status", stableKey: `recording-status|${account}|${RE}|${status}`, signatureVerified: true,
        verification: verified(), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded",
        url: `${e.BASE_URL}/api/voice/recording-status?segment=${reply.plan.segmentId}`, headers: {}, idempotencyToken: null,
        rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: CUSTOMER, RecordingSid: RE, RecordingStatus: status, ...extra }).toString()) });
      await applyPendingRecordingStatuses(f.worker.engine);
    }
    await f.callStatus(CUSTOMER);
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", outcome: "voicemail" });
    expect((await db.select().from(worklistItems))[0]).toMatchObject({ kind: "voicemail", reason: "menu", numberId: "num_calls" });
  });

  it("a queue choice made after the last agent left becomes a no-agents voicemail (never stranded)", async () => {
    await setTemplate("menu", menu);
    await menuCall();
    await sql`UPDATE agent_sessions SET last_heartbeat_at = clock_timestamp() - interval '10 minutes'`;
    const reply = await choose("1");
    expect(reply.status).toBe("voicemail");
    expect(await events("menu.routed")).toEqual([expect.objectContaining({ treatment: "voicemail", treatmentReason: "no-agents" })]);
  });

  it("invalid settings send the caller straight to the queue, and say so", async () => {
    await setTemplate("menu", { prompt: "", options: [] });
    const reply = await f.incoming(CUSTOMER);
    expect(reply.status).toBe("planned");
    expect(await events("menu.settings_invalid")).toEqual([expect.objectContaining({ numberId: "num_calls", fallback: "straight-to-queue" })]);
  });

  it("reads the greeting and the menu in the voice of the tenant's home country (26 Nov 2026): a US tenant hears Joanna", async () => {
    await sql`INSERT INTO outbound_settings (tenant_id, countries, purposes, home_country) VALUES (${f.tenantId}, '["US"]', '{"agent":[],"lead":[]}', 'US')`;
    await db.update(numbers).set({ callerIntro: true }).where(eq(numbers.id, "num_calls"));
    await setTemplate("open-closed", { openMessage: "Thanks for calling Codefox." });
    const r1 = await f.incoming(CUSTOMER);
    if (r1.status !== "planned") throw new Error(r1.status);
    expect(renderInboundDocument(r1.plan)).toMatch(/<Response><Say voice="Polly.Joanna-Neural" language="en-US">Thanks for calling Codefox.<\/Say><Dial/);
    await setTemplate("menu", menu);
    const r2 = await f.incoming("CA" + "2".repeat(32));
    if (r2.status !== "menu") throw new Error(r2.status);
    expect(renderMenuDocument(r2.plan)).toMatch(/<Say voice="Polly.Joanna-Neural" language="en-US">[^<]+<\/Say><\/Gather>/);
  });

  it("open-closed speaks its greeting before the join with the caller intro on; straight-to-queue stays today's document", async () => {
    await db.update(numbers).set({ callerIntro: true }).where(eq(numbers.id, "num_calls"));
    await setTemplate("open-closed", { openMessage: "Thanks for calling Codefox." });
    const r1 = await f.incoming(CUSTOMER);
    if (r1.status !== "planned") throw new Error(r1.status);
    expect(renderInboundDocument(r1.plan)).toMatch(/<Response><Say voice="Polly.Ayanda-Neural" language="en-ZA">Thanks for calling Codefox.<\/Say><Dial/);
    expect(renderInboundDocument(r1.plan)).not.toContain("waitUrl");
    await setTemplate("straight-to-queue", {});
    const r2 = await f.incoming("CA" + "2".repeat(32));
    if (r2.status !== "planned") throw new Error(r2.status);
    expect(renderInboundDocument(r2.plan)).toMatch(/<Response><Dial/);
  });

  it("0094: the caller intro off (the default) — no welcome, and the caller waits to the ringback; the menu still speaks", async () => {
    await setTemplate("open-closed", { openMessage: "Thanks for calling Codefox." });
    const r1 = await f.incoming(CUSTOMER);
    if (r1.status !== "planned") throw new Error(r1.status);
    const doc = renderInboundDocument(r1.plan);
    expect(doc).toMatch(/<Response><Dial/);
    expect(doc).not.toContain("Thanks for calling Codefox.");
    expect(doc).toMatch(/waitUrl="[^"]*\/api\/voice\/twilio\/ringback\?v=[0-9a-f]+"/);
    expect(r1.plan.prejoinBoundSeconds).toBe(0);
    await setTemplate("menu", menu);
    const r2 = await f.incoming("CA" + "4".repeat(32));
    if (r2.status !== "menu") throw new Error(r2.status);
    expect(r2.plan.prompt.text).toBeTruthy();
  });

  it("0078: a library prompt's stored audio plays — the welcome before the join, the menu's Gather — and its words once the file is gone", async () => {
    const [{ tenantId }] = await db.select({ tenantId: numbers.tenantId }).from(numbers).where(eq(numbers.id, "num_calls"));
    const audio = await uploadAudio(db, e.STORAGE_DIR, tenantId, synthWav(3, [t => 0.2 * Math.sin(2 * Math.PI * 300 * t)]));
    await db.insert(prompts).values({ id: "prm_aaaaaaaaaaaaaaaa", tenantId, name: "Welcome", text: "Welcome to Codefox.", source: "upload", uploadAudioId: audio.id });
    await db.insert(numberPrompts).values([{ numberId: "num_calls", slot: "welcome", promptId: "prm_aaaaaaaaaaaaaaaa" },
      { numberId: "num_calls", slot: "menu", promptId: "prm_aaaaaaaaaaaaaaaa" }]);
    const played = new RegExp(`<Play>${e.BASE_URL}/api/voice/prompt-audio/${audio.id}\\?s=[0-9a-f]{32}</Play>`);
    await db.update(numbers).set({ callerIntro: true }).where(eq(numbers.id, "num_calls"));
    await setTemplate("open-closed", {});
    const r1 = await f.incoming(CUSTOMER);
    if (r1.status !== "planned") throw new Error(r1.status);
    expect(renderInboundDocument(r1.plan)).toMatch(new RegExp(`<Response>${played.source}<Dial`));
    expect(r1.plan.prejoinBoundSeconds).toBe(3);
    await setTemplate("menu", menu);
    const r2 = await f.incoming("CA" + "3".repeat(32));
    if (r2.status !== "menu") throw new Error(r2.status);
    expect(renderMenuDocument(r2.plan)).toMatch(new RegExp(`actionOnEmptyResult="true">${played.source}</Gather>`));
    expect(r2.plan.prompt).toMatchObject({ text: "Welcome to Codefox.", boundSeconds: 3 });
    // Never silent: the file gone, the carrier reads the prompt's words.
    await rm(audioFile(e.STORAGE_DIR, audio.storageKey)!);
    const r3 = await f.incoming("CA" + "4".repeat(32));
    if (r3.status !== "menu") throw new Error(r3.status);
    expect(renderMenuDocument(r3.plan)).toContain(`<Say voice="Polly.Ayanda-Neural" language="en-ZA">Welcome to Codefox.</Say></Gather>`);
  });

  it("RECONCILERS covers menu.answer: the request is the evidence; an ended call with none closes by policy", async () => {
    await setTemplate("menu", menu);
    const m = await menuCall();
    const [cmd] = await db.select().from(commands).where(eq(commands.id, m.commandId));
    const reads = { fetchCall: async () => ({ status: "completed" }), listCallRecordings: async () => [], fetchParticipant: async () => null,
      listInProgress: async () => ({ sids: [], next: null }) };
    const ended = await lookUp(await lookupContext(cmd, reads));
    expect(ended.kind?.lookupKind).toMatch(/menu-request/);
    expect(ended.found).toEqual({ result: "absent", detail: { callStatus: "completed", legEnded: true } });
    await choose("1");
    const found = await lookUp(await lookupContext(cmd, reads));
    expect(found.found.result).toBe("found");
  });
});
