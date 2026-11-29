import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { admissions, callEvents, joinTokens } from "@/lib/db/schema/engine";
import { commands } from "@/lib/db/schema/executor";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { agentSessions, clients, numbers, tenants } from "@/lib/db/schema/scope";
import { agentLeg, listOffers } from "@/lib/agent/session";
import { listAgents } from "@/lib/lead/agents";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { workerFixture } from "@/lib/test/worker";
import { normalizeConferenceReceipt } from "@/lib/driver/twilio/conference-observation";
import { redactAgentJoin } from "@/lib/driver/twilio/agent-join-receipt";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { acceptService, agentJoinService } from "@/lib/worker/service";
import { claimSession, noteLine, releaseAccept } from "./agent";
import { correlateInbox } from "./observe";
import { configureVoicemail, isStaffed, sweepQueueVisits } from "./voicemail";

/**
 * EC console watchdog (QUEUE "Connecting watchdog"): a console whose phone line is dead accepts an offer, mints a
 * join token, and its browser never joins. Before, nothing told the engine: the caller stayed hidden behind the
 * accept (MW-6's grace, then review EA A1's unconfirmed-join hold until the token expired) and the agent showed as
 * ringing. Now the console gives "Connecting" 20 s, then releases the accept (`releaseAccept`), and while its line
 * is down it says so (`noteLine`), so it is neither offered calls nor counted as staffing the line.
 */
const e = env();
const account = e.TWILIO_ACCOUNT_SID!;
const address = "+27100000001";
const CA = "CA" + "1".repeat(32);
const AGENT_CA = "CA" + "9".repeat(32);
const app = "AP" + "7".repeat(32);
const TENANT = "tnt_rl";
let worker: Awaited<ReturnType<typeof workerFixture>>;
const verified = () => verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form");

async function conference(fields: Record<string, string>) {
  const r = await persistDelivery({ driver: "twilio", eventType: "conference-status", stableKey: null, signatureVerified: true, verification: verified(),
    receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
    rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, ConferenceSid: "CF" + "2".repeat(32), ...fields }).toString()) });
  await normalizeConferenceReceipt(r.inboxId, account);
  await correlateInbox(worker.engine);
}
/** A queued caller Twilio has confirmed in the room. */
async function queued() {
  const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
    verification: verified(), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
    rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: CA, To: address, From: "+27825550123", Direction: "inbound" }).toString()) });
  const reply = await worker.plan(r.inboxId);
  if (reply.status !== "planned") throw new Error(`expected the queue, got ${reply.status}`);
  await conference({ FriendlyName: reply.plan.mediaSessionId, CallSid: CA, ParticipantLabel: reply.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "1" });
  return reply.plan;
}
async function agent(name: string) {
  const userId = `usr_${name.padEnd(16, "x")}`.slice(0, 20);
  await db.insert(users).values({ id: userId, email: `${name}@rl.test`, name });
  return { userId, ...(await claimSession(worker.engine, userId, null)) };
}
/** Exactly what the agent-join route persists, then the join decision. */
async function join(joinToken: string, identity: string) {
  const safe = redactAgentJoin(Buffer.from(new URLSearchParams({ AccountSid: account, ApplicationSid: app, CallSid: AGENT_CA,
    Direction: "inbound", From: `client:${identity}`, Caller: `client:${identity}`, joinToken }).toString()));
  const minted = safe.candidateTokenHash ? await db.select().from(joinTokens).where(eq(joinTokens.tokenHash, safe.candidateTokenHash)) : [];
  safe.redaction.tokenHashes = minted.map(m => m.tokenHash);
  const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:agent-join", stableKey: null, signatureVerified: true,
    verification: verified(), receivedAt: new Date(), rawBody: safe.rawBody, url: `${e.BASE_URL}/api/voice/agent-join`, redaction: safe.redaction,
    contentType: "application/x-www-form-urlencoded", headers: {}, idempotencyToken: null });
  const service = agentJoinService(worker.engine, worker.executor, { baseUrl: e.BASE_URL, accountSid: account, planSecret: e.APP_SECRET, twimlAppSid: app });
  return worker.gate.run(() => service(r.inboxId));
}
async function accepted(a: { userId: string; agentSessionId: string; generation: number }, interactionId: string) {
  const r = await acceptService(worker.engine)({ ...a, interactionId });
  if (r.status !== "accepted") throw new Error(r.reason);
  return r;
}
/** Move the visit's clock: entered `seconds` ago (and the accept with it, keeping their offset). */
async function enteredAgo(interactionId: string, seconds: number) {
  await sql`UPDATE queue_visits SET accepted_at = accepted_at + ((clock_timestamp() - ${seconds} * interval '1 second') - entered_at),
    entered_at = clock_timestamp() - ${seconds} * interval '1 second' WHERE interaction_id = ${interactionId}`;
}
const events = async (type: string) => (await db.select().from(callEvents).orderBy(callEvents.logPosition)).filter(r => r.type === type);
const offered = async (userId: string) => (await listOffers(TENANT, userId)).map(o => o.interactionId);
const visit = async () => (await db.select().from(queueVisits))[0];

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); worker = await workerFixture();
  configureVoicemail(e.BASE_URL);
  await db.insert(tenants).values({ id: TENANT, name: "Release" });
  await db.insert(clients).values({ id: "cli_rl", tenantId: TENANT, name: "Release client" });
  await db.insert(numbers).values({ id: "num_rl", e164: address, tenantId: TENANT, clientId: "cli_rl", label: "Release line" });
});

describe("EC watchdog: releasing an accept whose browser never joined", () => {
  beforeEach(async () => { await staffTenant(TENANT); });

  it("no join reached us: the token is spent, the caller is offered again at once, a late join is refused, and max wait is not held", async () => {
    const call = await queued();
    const ann = await agent("ann");
    await enteredAgo(call.interactionId, 30);
    const a = await accepted(ann, call.interactionId);
    expect((await visit()).acceptedAt).not.toBeNull();

    expect(await releaseAccept(worker.engine, { ...ann, interactionId: call.interactionId, reason: "no-leg" })).toEqual({ status: "released", joined: false });
    expect((await db.select().from(joinTokens).where(eq(joinTokens.id, a.joinTokenId)))[0].usedAt).not.toBeNull();
    const [released] = await events("offer.released");
    expect(released.payload).toEqual({ agentSessionId: ann.agentSessionId, reason: "no-leg", joinTokenIds: [a.joinTokenId], withdrawnAdmissions: [] });
    expect(released.interactionId).toBe(call.interactionId);
    // Back in the queue, for everyone — the same agent too, once their line is back.
    expect(await offered(ann.userId)).toEqual([call.interactionId]);
    // MW-6's grace hung on an accept that could still connect; this one cannot.
    expect((await visit()).acceptedAt).toBeNull();
    // The browser's INVITE turning up late with the released token joins nobody.
    expect(await join(a.joinToken, ann.agentSessionId)).toEqual({ status: "refused", reason: "token_spent" });
    // Max wait runs on time: no grace, and no unconfirmed join holding it (review EA A1) — before, this waited until 130 s and the token's expiry.
    await enteredAgo(call.interactionId, 120.2);
    await sweepQueueVisits(worker.engine);
    expect(await visit()).toMatchObject({ state: "left", exitReason: "timed-out", next: "voicemail" });
    expect((await events("queue.left"))[0].payload).toMatchObject({ graceApplied: false });
  });

  it("unreleased, the same dead accept holds the caller past max wait — what the console's release now ends", async () => {
    const call = await queued();
    const ann = await agent("ann");
    await enteredAgo(call.interactionId, 30);
    await accepted(ann, call.interactionId);
    await enteredAgo(call.interactionId, 125);
    await sweepQueueVisits(worker.engine);
    expect(await visit()).toMatchObject({ state: "waiting" }); // MW-6's grace, then the unspent token (review EA A1)
  });

  it("a join decided but never confirmed (the leg died before the room): withdrawn, its leg ended, the caller offered again", async () => {
    const call = await queued();
    const ann = await agent("ann");
    const a = await accepted(ann, call.interactionId);
    const joined = await join(a.joinToken, ann.agentSessionId);
    if (joined.status !== "planned") throw new Error(joined.reason);
    expect(await offered(ann.userId)).toEqual([]); // the admitted agent holds the room
    // Ruling: a join decided but never confirmed stays null for the console, before the release and after it.
    expect(await agentLeg(ann.agentSessionId, call.interactionId)).toBeNull();

    expect(await releaseAccept(worker.engine, { ...ann, interactionId: call.interactionId, reason: "line-down" })).toEqual({ status: "released", joined: false });
    expect(await agentLeg(ann.agentSessionId, call.interactionId)).toBeNull();
    expect((await db.select().from(admissions).where(eq(admissions.id, joined.plan.admissionId)))[0].state).toBe("refused");
    expect((await db.select().from(commands)).some(c => c.desiredEffect.kind === "leg.terminate-obsolete" && c.desiredEffect.legId === joined.plan.legId)).toBe(true);
    expect((await events("offer.released"))[0].payload).toEqual({ agentSessionId: ann.agentSessionId, reason: "line-down", joinTokenIds: [],
      withdrawnAdmissions: [joined.plan.admissionId] });
    expect(await offered(ann.userId)).toEqual([call.interactionId]);
  });

  it("a member who did join is left alone: the console's own hang-up is a lost agent (SP-4), not a release", async () => {
    const call = await queued();
    const ann = await agent("ann");
    const a = await accepted(ann, call.interactionId);
    const joined = await join(a.joinToken, ann.agentSessionId);
    if (joined.status !== "planned") throw new Error(joined.reason);
    await conference({ FriendlyName: call.mediaSessionId, CallSid: AGENT_CA, ParticipantLabel: joined.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "2" });

    expect(await releaseAccept(worker.engine, { ...ann, interactionId: call.interactionId, reason: "no-leg" })).toEqual({ status: "released", joined: true });
    expect((await db.select().from(admissions).where(eq(admissions.id, joined.plan.admissionId)))[0].state).toBe("admitted");
    expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "leg.terminate-obsolete")).toEqual([]);
    expect(await events("offer.released")).toEqual([]);
  });

  it("only this session's accept: another agent's token stands (and keeps the grace); a stale console is refused", async () => {
    const call = await queued();
    const ann = await agent("ann"), bob = await agent("bob");
    await accepted(ann, call.interactionId);
    const b = await accepted(bob, call.interactionId);
    await releaseAccept(worker.engine, { ...ann, interactionId: call.interactionId, reason: "no-leg" });
    expect((await db.select().from(joinTokens).where(eq(joinTokens.id, b.joinTokenId)))[0].usedAt).toBeNull();
    expect((await visit()).acceptedAt).not.toBeNull();
    expect(await releaseAccept(worker.engine, { ...ann, generation: ann.generation + 1, interactionId: call.interactionId, reason: "no-leg" }))
      .toEqual({ status: "refused", reason: "stale_session" });
  });
});

describe("EC watchdog: a console whose phone line is down says so", () => {
  it("down: not staffing the line (MW-2) and not available, with the reason in the log; up: back", async () => {
    const ann = await agent("ann");
    expect(await isStaffed(db as never, TENANT)).toBe(true); // the claim is a heartbeat
    expect(await noteLine(worker.engine, { ...ann, up: false, reason: "signed out by the phone service" })).toEqual({ status: "noted" });
    expect(await isStaffed(db as never, TENANT)).toBe(false);
    expect((await db.select().from(agentSessions).where(eq(agentSessions.id, ann.agentSessionId)))[0].lastHeartbeatAt).toBeNull();
    expect((await events("agent.line_lost"))[0].payload).toEqual({ agentSessionId: ann.agentSessionId, reason: "signed out by the phone service" });
    expect(await noteLine(worker.engine, { ...ann, up: true, reason: null })).toEqual({ status: "noted" });
    expect(await isStaffed(db as never, TENANT)).toBe(true);
    expect((await events("agent.line_restored"))[0].payload).toEqual({ agentSessionId: ann.agentSessionId, reason: null });
    expect(await noteLine(worker.engine, { ...ann, generation: ann.generation + 1, up: false, reason: "x" })).toEqual({ status: "refused", reason: "stale_session" });
  });

  it("Team (stage 1e): a line that dropped reads \"Phone line down\" with its reason, not plain offline — this session's line only", async () => {
    const ann = await agent("ann"), bob = await agent("bob");
    const team = async () => Object.fromEntries((await listAgents()).filter(a => a.userId === ann.userId || a.userId === bob.userId)
      .map(a => [a.name, { state: a.state, lineDown: a.lineDown }]));
    expect(await team()).toEqual({ ann: { state: "available", lineDown: null }, bob: { state: "available", lineDown: null } });
    await noteLine(worker.engine, { ...ann, up: false, reason: "signed out by the phone service" });
    const [lost] = await events("agent.line_lost");
    const down = await team();
    // Still not available (MW-2, the transfer picker): the state stays offline, and the line's fate says why.
    expect(down).toEqual({ ann: { state: "offline", lineDown: { reason: "signed out by the phone service", since: lost.recordedAt.toISOString() } },
      bob: { state: "available", lineDown: null } });
    expect((await listAgents()).find(a => a.userId === ann.userId)!.since).toBe(lost.recordedAt.toISOString());
    // Back up: available again, and nothing about the line.
    await noteLine(worker.engine, { ...ann, up: true, reason: null });
    expect((await team()).ann).toEqual({ state: "available", lineDown: null });
    // A drop with no reason given still says the line is down.
    await noteLine(worker.engine, { ...ann, up: false, reason: null });
    expect((await team()).ann).toMatchObject({ state: "offline", lineDown: { reason: null } });
    // A new console session starts clean: the old session's lost line is not this one's.
    const again = { userId: ann.userId, ...(await claimSession(worker.engine, ann.userId, null)) };
    expect(again.agentSessionId).not.toBe(ann.agentSessionId);
    expect((await team()).ann).toEqual({ state: "available", lineDown: null });
    // A console that stops heartbeating without a line event is plain offline, as before.
    await sql`UPDATE agent_sessions SET last_heartbeat_at = clock_timestamp() - interval '1 hour' WHERE id = ${bob.agentSessionId}`;
    expect((await team()).bob).toEqual({ state: "offline", lineDown: null });
  });
});

/**
 * Reliability A: a tab closed right after Accept (no console left to release) is bounded only by the join token's
 * life — it holds the caller back from max wait (review EA A1) and shows the agent as ringing. 60 s was a guess; the
 * console gives up Connecting at 20 s from the click, and on `cape_dev` (321 Telnyx joins, 1–) the join
 * reached us 1.7 s after the accept at the median, 2.3 s at p95, 3.2 s at p99 and 3.7 s at worst. 25 s is the
 * console's 20 plus margin, nearly 7× the slowest join seen.
 */
describe("reliability A: the join token lives 25 s", () => {
  beforeEach(async () => { await staffTenant(TENANT); });
  /** The token was minted `seconds` ago: its expiry moved, which is all any reader asks of it (`expires_at > clock_timestamp()`). */
  const tokenAged = (seconds: number) => sql`UPDATE join_tokens SET expires_at = expires_at - ${seconds} * interval '1 second'`;

  it("minted for 25 s", async () => {
    const call = await queued();
    const ann = await agent("ann");
    const a = await accepted(ann, call.interactionId);
    const [row] = await db.select().from(joinTokens).where(eq(joinTokens.id, a.joinTokenId));
    // `created_at` is the transaction's start, `expires_at` the clock at the insert: a few ms apart.
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeGreaterThanOrEqual(25_000);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeLessThan(26_000);
  });

  it("a dead accept no longer holds the caller 26 s later: max wait (and MW-6's grace) runs out and they go to voicemail", async () => {
    const call = await queued();
    const ann = await agent("ann");
    await enteredAgo(call.interactionId, 110);
    await accepted(ann, call.interactionId); // at 110 s: inside max wait, so MW-6's 10 s grace applies
    await enteredAgo(call.interactionId, 136); // 26 s after the accept: past max wait plus grace
    await tokenAged(26);
    await sweepQueueVisits(worker.engine);
    expect(await visit()).toMatchObject({ state: "left", exitReason: "timed-out", next: "voicemail" });
  });

  it("a slow but legitimate join still connects: 20 s after the accept (the console's own limit) the token is live", async () => {
    const call = await queued();
    const ann = await agent("ann");
    const a = await accepted(ann, call.interactionId);
    await tokenAged(20);
    expect((await join(a.joinToken, ann.agentSessionId)).status).toBe("planned");
  });

  it("a join 25 s after the accept is refused as expired", async () => {
    const call = await queued();
    const ann = await agent("ann");
    const a = await accepted(ann, call.interactionId);
    await tokenAged(25);
    expect(await join(a.joinToken, ann.agentSessionId)).toEqual({ status: "refused", reason: "token_expired" });
  });
});

/**
 * Orchestrator ruling: On call only once the server confirms her join. The console asks `agentLeg` (via the
 * status read) once her browser leg answers; a browser leg that ends while it is still null never connected, and is
 * handed back whatever her role — the decision no longer rests on call detail's 404, which an admin or lead never gets.
 */
describe("ruling 10 Oct: her join confirmed, read by the console", () => {
  beforeEach(async () => { await staffTenant(TENANT); });

  it("null through the accept and the join document; joined once the member is in the room; left once she goes; this session only", async () => {
    const call = await queued();
    const ann = await agent("ann"), bob = await agent("bob");
    expect(await agentLeg(ann.agentSessionId, call.interactionId)).toBeNull();
    const a = await accepted(ann, call.interactionId);
    expect(await agentLeg(ann.agentSessionId, call.interactionId)).toBeNull();
    // The document is served and the browser answered: the dead leg looked exactly like this, and stays null.
    const joined = await join(a.joinToken, ann.agentSessionId);
    if (joined.status !== "planned") throw new Error(joined.reason);
    expect(await agentLeg(ann.agentSessionId, call.interactionId)).toBeNull();
    await conference({ FriendlyName: call.mediaSessionId, CallSid: AGENT_CA, ParticipantLabel: joined.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "2" });
    expect(await agentLeg(ann.agentSessionId, call.interactionId)).toBe("joined");
    expect(await agentLeg(bob.agentSessionId, call.interactionId)).toBeNull();
    await conference({ FriendlyName: call.mediaSessionId, CallSid: AGENT_CA, ParticipantLabel: joined.plan.legId, StatusCallbackEvent: "participant-leave", SequenceNumber: "3" });
    expect(await agentLeg(ann.agentSessionId, call.interactionId)).toBe("left");
  });
});
