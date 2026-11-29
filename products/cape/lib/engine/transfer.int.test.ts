import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql as dsql } from "drizzle-orm";
import { db, sql } from "@/lib/db/client";
import { ownerSql, rewriteLog } from "@/lib/test/db";
import { admissions, callEvents, interactions } from "@/lib/db/schema/engine";
import { commands } from "@/lib/db/schema/executor";
import { holdSpans, queues, transfers } from "@/lib/db/schema/hold-transfer";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { clients } from "@/lib/db/schema/scope";
import { listOffers, noteTransferAlerting } from "@/lib/agent/session";
import { callDetail } from "@/lib/calls/query";
import { dispatchCleanup, dispatchHolds, dispatchRedirects } from "@/lib/executor/cleanup";
import { callFixture } from "@/lib/test/calls";
import { expectTickFailure } from "@/lib/test/tick-guard";
import { hangUp, wrapUp } from "./agent";
import { holdCall } from "./hold";
import { declineOffer, sweepTransfers, transferCall, transferTargets } from "./transfer";
import { configureVoicemail, sweepQueueVisits } from "./voicemail";
import { decide } from "./decide";
import { queueTermination } from "./reattach";
import { correlateInbox } from "./observe";
import { tickItem } from "./tick-item";
import { prepareSubmission } from "@/lib/executor/submissions";

const CUSTOMER = "CA" + "1".repeat(32), A_LEG = "CA" + "9".repeat(32), B_LEG = "CA" + "8".repeat(32), C_LEG = "CA" + "7".repeat(32);
let f: Awaited<ReturnType<typeof callFixture>>;
type Agent = Awaited<ReturnType<typeof f.agent>>;
const ended: string[] = [], holds: Array<{ callSid: string; hold: boolean }> = [];
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(e => e.payload);
const row = async () => (await db.select().from(transfers))[0];
const ref = (a: Agent, interactionId: string) => ({ userId: a.userId, agentSessionId: a.agentSessionId, generation: a.generation, interactionId });

async function dispatch() {
  await dispatchCleanup(f.worker.engine, f.worker.gate, async ({ callSid }) => { ended.push(callSid); });
  await dispatchHolds(f.worker.engine, f.worker.gate, async ({ callSid, hold }) => { holds.push({ callSid, hold }); });
}
/** A talking to the caller; B signed in and available. */
async function onCallWithB() {
  const call = await f.customerCall(CUSTOMER);
  const a = await f.agent("ann@example.com", "Ann");
  const b = await f.agent("bea@example.com", "Bea");
  const joined = await f.answer(call, a, A_LEG);
  return { call, a, b, joined, id: call.plan.interactionId };
}
/** The executor ends A's leg and Twilio confirms it left the room. */
async function originatorLeaves(call: Awaited<ReturnType<typeof f.customerCall>>, legId: string) {
  await dispatch();
  await f.conferenceEvent({ ...call.room, CallSid: A_LEG, ParticipantLabel: legId, StatusCallbackEvent: "participant-leave" });
}
async function toB(s: Awaited<ReturnType<typeof onCallWithB>>, note: string | null = "Wants the refund team") {
  const r = await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "agent", userId: s.b.userId }, note });
  if (r.status !== "accepted") throw new Error(r.reason);
  await originatorLeaves(s.call, s.joined.plan.legId);
  return r.transferId;
}
const age = (column: "initiated_at" | "alerted_at" | "accepted_at" | "return_offered_at" | "return_accepted_at", seconds: number) =>
  sql`UPDATE transfers SET ${sql(column)} = clock_timestamp() - ${seconds} * interval '1 second'`;

describe("M1 slice 3: blind transfer to an agent (TX-3 … TX-6)", () => {
  beforeEach(async () => { f = await callFixture(); ended.length = 0; holds.length = 0; configureVoicemail("https://calls.test.invalid"); });

  it("ends the sender's leg, holds the caller, offers the target a marked transfer, and completes on the target's join", async () => {
    const s = await onCallWithB();
    const r = await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "agent", userId: s.b.userId }, note: "Wants the refund team" });
    expect(r).toEqual({ status: "accepted", transferId: expect.stringMatching(/^trf_/) });
    expect((await db.select().from(admissions).where(eq(admissions.id, s.joined.plan.admissionId)))[0].state).toBe("refused");
    expect((await db.select().from(interactions))[0].routingGeneration).toBe(2);
    expect(await row()).toMatchObject({ state: "offered", kind: "agent", targetUserId: s.b.userId, reservationUntil: expect.any(Date), note: "Wants the refund team" });
    await dispatch();
    expect(ended).toEqual([A_LEG]);
    expect(holds).toEqual([{ callSid: CUSTOMER, hold: true }]);
    expect((await db.select().from(holdSpans))[0]).toMatchObject({ cause: "transfer" });
    // Until Twilio confirms A left, nobody is let in (C0 A1).
    expect(await listOffers(f.tenantId, s.b.userId)).toEqual([]);
    await f.conferenceEvent({ ...s.call.room, CallSid: A_LEG, ParticipantLabel: s.joined.plan.legId, StatusCallbackEvent: "participant-leave" });
    // A's leave is not a drop: no orphan, no re-attach offer to A, nothing for anyone else.
    expect(await events("interaction.orphaned")).toEqual([]);
    expect(await listOffers(f.tenantId, s.a.userId)).toEqual([]);
    expect(await listOffers(f.tenantId, "usr_staff0xxxxxxxxxx")).toEqual([]);
    const offers = await listOffers(f.tenantId, s.b.userId);
    expect(offers).toEqual([expect.objectContaining({ interactionId: s.id, reattach: false, returned: null,
      transfer: { fromName: "Ann", note: "Wants the refund team" } })]);
    await noteTransferAlerting(s.b.userId, [s.id]);
    expect((await row()).alertedAt).toBeInstanceOf(Date);
    // A's console had not noticed: its Hang up must not end the caller's call.
    expect(await hangUp(f.worker.engine, ref(s.a, s.id))).toEqual({ status: "refused", reason: "not_on_call" });
    const joined = await f.answer(s.call, s.b, B_LEG);
    expect(await row()).toMatchObject({ state: "completed", acceptedSessionId: s.b.agentSessionId, resolvedAt: expect.any(Date) });
    await dispatch();
    expect(holds.at(-1)).toEqual({ callSid: CUSTOMER, hold: false });
    const [completed] = await events("transfer.completed");
    expect(completed).toMatchObject({ kind: "agent", setupSeconds: expect.any(Number), alertingSeconds: expect.any(Number), connectSeconds: expect.any(Number) });
    // A wraps up the call they handed on; B now owns it (hold works for B, not A).
    expect(await wrapUp(f.worker.engine, { ...ref(s.a, s.id), outcome: "resolved", note: null })).toEqual({ status: "recorded" });
    expect(await holdCall(f.worker.engine, { ...ref(s.a, s.id), hold: true })).toEqual({ status: "refused", reason: "not_your_call" });
    expect((await holdCall(f.worker.engine, { ...ref(s.b, s.id), hold: true })).status).toBe("ok");
    void joined;
    const detail = await callDetail({ id: s.a.userId, role: "member" }, s.id);
    expect(detail!.timeline.map(t => t.type)).toEqual(expect.arrayContaining(["transfer.initiated", "transfer.accepted", "transfer.completed"]));
    expect(detail!.timeline.find(t => t.type === "transfer.initiated")!.detail).toContain("Wants the refund team");
    // Design pass phase 5: the recording's marks name who joined and whom the transfer went to.
    expect(detail!.timeline.find(t => t.type === "transfer.initiated")!.who).toBe("Bea");
    expect(detail!.timeline.filter(t => t.type === "member.joined" && t.legRole === "agent").map(t => [t.who, t.legId])).toEqual([["Ann", s.joined.plan.legId], ["Bea", joined.plan.legId]]);
    expect(detail!.timeline.find(t => t.type === "hold.requested")!.cause).toBe("transfer");
  });

  it("refuses stale sessions, other agents' calls, unavailable targets and ended calls", async () => {
    const s = await onCallWithB();
    const T = (a: Agent, target: { kind: "agent"; userId: string } | { kind: "queue"; queueId: string }, extra = {}) =>
      transferCall(f.worker.engine, { ...ref(a, s.id), target, note: null, ...extra });
    expect(await T(s.a, { kind: "agent", userId: s.b.userId }, { generation: s.a.generation + 5 })).toEqual({ status: "refused", reason: "stale_session" });
    expect(await T(s.b, { kind: "agent", userId: s.a.userId })).toEqual({ status: "refused", reason: "not_your_call" });
    expect(await T(s.a, { kind: "agent", userId: s.a.userId })).toEqual({ status: "refused", reason: "target_unavailable" });
    const offline = await f.agent("olly@example.com");
    await sql`UPDATE agent_sessions SET last_heartbeat_at = clock_timestamp() - interval '5 minutes' WHERE id = ${offline.agentSessionId}`;
    expect(await T(s.a, { kind: "agent", userId: offline.userId })).toEqual({ status: "refused", reason: "target_unavailable" });
    expect(await T(s.a, { kind: "agent", userId: "usr_nobodyxxxxxxxxxx" })).toEqual({ status: "refused", reason: "target_unavailable" });
    // TX-13: another client's queue is refused.
    await db.insert(clients).values({ id: "cli_other", tenantId: f.tenantId, name: "Other" });
    await db.insert(queues).values({ id: "que_otherxxxxxxxxxxx", tenantId: f.tenantId, clientId: "cli_other", name: "Other queue", isDefault: true });
    expect(await T(s.a, { kind: "queue", queueId: "que_otherxxxxxxxxxxx" })).toEqual({ status: "refused", reason: "target_unavailable" });
    // A target who is on a call is busy.
    const second = await f.customerCall("CA" + "2".repeat(32));
    await f.answer(second, s.b, B_LEG);
    const targets = await transferTargets(db, f.tenantId, s.a.userId);
    expect(targets.find(t => t.userId === s.b.userId)?.state).toBe("busy");
    expect(targets.find(t => t.userId === offline.userId)?.state).toBe("offline");
    expect(await T(s.a, { kind: "agent", userId: s.b.userId })).toEqual({ status: "refused", reason: "target_unavailable" });
    await f.conferenceEvent({ ...s.call.room, StatusCallbackEvent: "conference-end" });
    expect(await T(s.a, { kind: "agent", userId: offline.userId })).toEqual({ status: "refused", reason: "call_ended" });
    expect(await db.select().from(transfers)).toEqual([]);
  });

  it("setup timeout: the target's console never showed it — back to the sender with a notice, who re-joins and the caller is unheld", async () => {
    const s = await onCallWithB();
    await toB(s);
    await age("initiated_at", 10.5);
    await sweepTransfers(f.worker.engine);
    expect(await row()).toMatchObject({ state: "failed", failureCause: "setup", returnTarget: "originator", returnState: "offered" });
    const [failed] = await events("transfer.failed");
    expect(failed).toMatchObject({ kind: "agent", cause: "setup", returnTarget: "originator", alertingSeconds: null, setupSeconds: expect.any(Number) });
    expect(failed.setupSeconds as number).toBeGreaterThanOrEqual(10);
    expect(await listOffers(f.tenantId, s.b.userId)).toEqual([]);
    expect(await listOffers(f.tenantId, s.a.userId)).toEqual([expect.objectContaining({ interactionId: s.id, returned: { cause: "setup" }, transfer: null })]);
    await f.answer(s.call, s.a, "CA" + "6".repeat(32));
    expect(await row()).toMatchObject({ returnState: "connected" });
    expect(await events("transfer.returned")).toEqual([expect.objectContaining({ cause: "setup", returnTarget: "originator" })]);
    await dispatch();
    expect(holds.at(-1)).toEqual({ callSid: CUSTOMER, hold: false });
    // Back on the call: A's hang-up works again.
    expect(await hangUp(f.worker.engine, ref(s.a, s.id))).toEqual({ status: "ended" });
  });

  it("alerting: an accept at 19.9 s wins; at 20 s the offer is gone and the transfer fails no-answer", async () => {
    const s = await onCallWithB();
    await toB(s);
    await noteTransferAlerting(s.b.userId, [s.id]);
    await age("alerted_at", 19.9);
    const accepted = await f.acceptOffer({ ...ref(s.b, s.id) });
    expect(accepted.status).toBe("accepted");
    await sweepTransfers(f.worker.engine);
    expect(await row()).toMatchObject({ state: "accepted" });
    expect((await events("transfer.accepted"))[0]).toMatchObject({ alertingSeconds: expect.any(Number), alertingPointBy: "offer-delivered" });

    // A second call, the same transfer, one tick later.
    await f.callStatus(CUSTOMER);
    const t = await f.customerCall("CA" + "3".repeat(32));
    const a2 = await f.agent("cal@example.com", "Cal");
    const j2 = await f.answer(t, a2, "CA" + "4".repeat(32));
    const b2 = await f.agent("dee@example.com", "Dee");
    const r = await transferCall(f.worker.engine, { ...ref(a2, t.plan.interactionId), target: { kind: "agent", userId: b2.userId }, note: null });
    if (r.status !== "accepted") throw new Error(r.reason);
    await dispatch();
    await f.conferenceEvent({ ...t.room, CallSid: "CA" + "4".repeat(32), ParticipantLabel: j2.plan.legId, StatusCallbackEvent: "participant-leave" });
    await noteTransferAlerting(b2.userId, [t.plan.interactionId]);
    await sql`UPDATE transfers SET alerted_at = clock_timestamp() - interval '20.05 seconds' WHERE id = ${r.transferId}`;
    expect(await f.acceptOffer({ ...ref(b2, t.plan.interactionId) })).toEqual({ status: "refused", reason: "offer_gone" });
    await sweepTransfers(f.worker.engine);
    const [late] = await db.select().from(transfers).where(eq(transfers.id, r.transferId));
    expect(late).toMatchObject({ state: "failed", failureCause: "no-answer", returnTarget: "originator" });
    const failed = (await events("transfer.failed")).at(-1)!;
    expect(failed.alertingSeconds as number).toBeGreaterThanOrEqual(20);
  });

  it("a target who declines fails it at once (refused), and the return goes to the sender", async () => {
    const s = await onCallWithB();
    await toB(s);
    expect(await declineOffer(f.worker.engine, ref(s.b, s.id))).toEqual({ status: "ok" });
    expect(await row()).toMatchObject({ state: "failed", failureCause: "refused", returnState: "offered" });
    expect((await listOffers(f.tenantId, s.a.userId))[0].returned).toEqual({ cause: "refused" });
    // A decline of something already gone is still fine.
    expect(await declineOffer(f.worker.engine, ref(s.b, s.id))).toEqual({ status: "ok" });
    expect(await declineOffer(f.worker.engine, { ...ref(s.b, s.id), generation: 99 })).toEqual({ status: "refused", reason: "stale_session" });
  });

  it("the sender has gone: back to the originating queue as a new visit, age kept, and max wait still protects the caller", async () => {
    const s = await onCallWithB();
    await toB(s);
    await sql`UPDATE agent_sessions SET state = 'ended', ended_at = clock_timestamp() WHERE id = ${s.a.agentSessionId}`;
    await declineOffer(f.worker.engine, ref(s.b, s.id));
    const t = await row();
    expect(t).toMatchObject({ state: "failed", failureCause: "refused", returnTarget: "queue", returnState: null, returnVisitId: expect.stringMatching(/^qvs_/) });
    const visits = await db.select().from(queueVisits).orderBy(queueVisits.createdAt);
    expect(visits).toHaveLength(2);
    expect(visits[0]).toMatchObject({ cause: "entry", state: "left", exitReason: "answered" });
    expect(visits[1]).toMatchObject({ cause: "transfer-return", state: "waiting", transferId: t.id, queueId: visits[0].queueId });
    expect(visits[1].orderingAt?.getTime()).toBe(visits[0].enteredAt.getTime());
    expect((await events("queue.entered")).at(-1)).toMatchObject({ cause: "transfer-return", ageKept: true });
    // An ordinary offer again — to anyone, including the returning B, with no re-attach for A.
    expect(await listOffers(f.tenantId, "usr_staff0xxxxxxxxxx")).toEqual([expect.objectContaining({ interactionId: s.id, transfer: null, returned: null, reattach: false })]);
    // Max wait: the new visit is measured as an ordinary live visit, and a caller nobody takes goes to voicemail.
    await sql`UPDATE queue_visits SET entered_at = clock_timestamp() - interval '121 seconds' WHERE id = ${visits[1].id}`;
    await sweepQueueVisits(f.worker.engine);
    const [after] = await db.select().from(queueVisits).where(eq(queueVisits.id, visits[1].id));
    expect(after).toMatchObject({ state: "left", exitReason: "timed-out", redirectCommandId: expect.stringMatching(/^cmd_/) });
    // The redirect is not refused because an agent answered BEFORE the transfer (that was another visit).
    const sent: string[] = [];
    await dispatchRedirects(f.worker.engine, f.worker.gate, async ({ callSid }) => { sent.push(callSid); });
    expect(sent).toEqual([CUSTOMER]);
  });

  it("a return the sender never takes (10 s) goes to the queue; a late join by the old target is refused", async () => {
    const s = await onCallWithB();
    await toB(s);
    const accepted = await f.acceptOffer(ref(s.b, s.id));
    if (accepted.status !== "accepted") throw new Error(accepted.reason);
    await age("accepted_at", 11); // B accepted but never connected
    await sweepTransfers(f.worker.engine);
    expect(await row()).toMatchObject({ failureCause: "connect", returnState: "offered" });
    expect((await listOffers(f.tenantId, s.a.userId))[0].returned).toEqual({ cause: "setup" }); // connect reads as setup in the console's three words
    expect((await f.connect(accepted.joinToken, s.b.agentSessionId, B_LEG)).status).toBe("refused");
    await age("return_offered_at", 11);
    await sweepTransfers(f.worker.engine);
    expect(await row()).toMatchObject({ returnState: "failed", returnFailureCause: "no-answer", returnVisitId: expect.stringMatching(/^qvs_/) });
    expect(await events("transfer.return_failed")).toEqual([expect.objectContaining({ cause: "no-answer", next: "queue" })]);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.state, "waiting")))).toHaveLength(1);
  });

  it("the target goes offline while offered: fails at once, and the return reaches the sender", async () => {
    const s = await onCallWithB();
    await toB(s);
    expect((await transferTargets(db, f.tenantId, s.a.userId)).find(t => t.userId === s.b.userId)?.state).toBe("busy");
    await sql`UPDATE agent_sessions SET state = 'ended', ended_at = clock_timestamp() WHERE id = ${s.b.agentSessionId}`;
    await sweepTransfers(f.worker.engine);
    expect(await row()).toMatchObject({ state: "failed", failureCause: "setup", returnTarget: "originator" });
  });

  it("the caller hangs up while being transferred: the transfer is cancelled, not failed, and nothing is offered", async () => {
    const s = await onCallWithB();
    await toB(s);
    await f.callStatus(CUSTOMER, "completed");
    expect((await db.select().from(interactions))[0].state).toBe("closed");
    expect(await row()).toMatchObject({ state: "cancelled", returnTarget: null });
    expect(await events("transfer.cancelled")).toEqual([expect.objectContaining({ reason: "call-ended", phase: "target" })]);
    expect(await events("transfer.failed")).toEqual([]);
    expect(await listOffers(f.tenantId, s.b.userId)).toEqual([]);
    expect(await f.acceptOffer(ref(s.b, s.id))).toEqual({ status: "refused", reason: "offer_gone" });
    expect((await db.select().from(holdSpans))[0].closeReason).toBe("call-ended");
    await sweepTransfers(f.worker.engine);
    expect(await events("transfer.failed")).toEqual([]);
  });

  it("the sender hangs up during the transfer: refused, and their leg leaving changes nothing", async () => {
    const s = await onCallWithB();
    const r = await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "agent", userId: s.b.userId }, note: null });
    expect(r.status).toBe("accepted");
    expect(await hangUp(f.worker.engine, ref(s.a, s.id))).toEqual({ status: "refused", reason: "not_on_call" });
    // The browser drops before the executor's termination lands.
    await f.callStatus(A_LEG, "completed");
    await f.conferenceEvent({ ...s.call.room, CallSid: A_LEG, ParticipantLabel: s.joined.plan.legId, StatusCallbackEvent: "participant-leave" });
    expect((await db.select().from(interactions))[0].state).toBe("live");
    expect(await events("interaction.orphaned")).toEqual([]);
    expect(await row()).toMatchObject({ state: "offered" });
    expect((await db.select().from(commands).where(and(eq(commands.state, "pending"), dsql`desired_effect->>'kind' = 'member.hold'`)))).toHaveLength(1);
  });

  it("the sender holds a return reservation: no other work for 40 s", async () => {
    const s = await onCallWithB();
    await toB(s);
    const other = await f.customerCall("CA" + "5".repeat(32));
    expect((await listOffers(f.tenantId, s.a.userId)).map(o => o.interactionId)).not.toContain(other.plan.interactionId);
    expect(await f.acceptOffer(ref(s.a, other.plan.interactionId))).toEqual({ status: "refused", reason: "offer_gone" });
    expect((await transferTargets(db, f.tenantId, s.b.userId)).find(t => t.userId === s.a.userId)?.state).toBe("busy");
    await sql`UPDATE transfers SET reservation_until = clock_timestamp() - interval '1 second'`;
    expect((await listOffers(f.tenantId, s.a.userId)).map(o => o.interactionId)).toContain(other.plan.interactionId);
  });
});

describe("M1 slice 3: blind transfer to a queue (TX-7)", () => {
  beforeEach(async () => { f = await callFixture(); ended.length = 0; holds.length = 0; configureVoicemail("https://calls.test.invalid"); });

  it("opens a new visit with a new entry time, offers it to everyone, and the next agent's join unholds the caller", async () => {
    const s = await onCallWithB();
    const [queue] = await db.select().from(queues);
    const r = await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "queue", queueId: queue.id }, note: null });
    expect(r.status).toBe("accepted");
    expect(await row()).toMatchObject({ kind: "queue", state: "completed", targetQueueId: queue.id, reservationUntil: null });
    const visits = await db.select().from(queueVisits).orderBy(queueVisits.createdAt);
    expect(visits[1]).toMatchObject({ cause: "transfer", state: "waiting", orderingAt: null, queueId: queue.id });
    await originatorLeaves(s.call, s.joined.plan.legId);
    // No return reservation on a queue transfer, and no re-attach for the sender.
    expect(await listOffers(f.tenantId, s.a.userId)).toEqual([expect.objectContaining({ interactionId: s.id, reattach: false, transfer: null })]);
    const c = await f.agent("cat@example.com", "Cat");
    await f.answer(s.call, c, C_LEG);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.id, visits[1].id)))[0]).toMatchObject({ state: "left", exitReason: "answered" });
    await dispatch();
    expect(holds.at(-1)).toEqual({ callSid: CUSTOMER, hold: false });
  });

  it("max wait fires on a transferred caller: the earlier answer does not count as this visit's answer", async () => {
    const s = await onCallWithB();
    const [queue] = await db.select().from(queues);
    await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "queue", queueId: queue.id }, note: null });
    await originatorLeaves(s.call, s.joined.plan.legId);
    await sql`UPDATE queue_visits SET entered_at = clock_timestamp() - interval '120 seconds' WHERE cause = 'transfer'`;
    expect(await listOffers(f.tenantId, s.b.userId)).toEqual([]);
    await sweepQueueVisits(f.worker.engine);
    const [visit] = await db.select().from(queueVisits).where(eq(queueVisits.cause, "transfer"));
    expect(visit).toMatchObject({ exitReason: "timed-out", next: "voicemail" });
    const sent: string[] = [];
    await dispatchRedirects(f.worker.engine, f.worker.gate, async ({ callSid }) => { sent.push(callSid); });
    expect(sent).toEqual([CUSTOMER]);
  });
});

describe("DI A1: the anchored caller survives agent-routing generations", () => {
  beforeEach(async () => { f = await callFixture(); ended.length = 0; holds.length = 0; configureVoicemail("https://calls.test.invalid"); });

  /** A redelivered customer `participant-join` with no SequenceNumber: no occurrence key, a fresh observation (OBS-24). */
  const repeatCustomerJoin = (call: Awaited<ReturnType<typeof f.customerCall>>) =>
    f.conferenceEvent({ ...call.room, CallSid: CUSTOMER, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "" });
  const customerAdmission = async (call: Awaited<ReturnType<typeof f.customerCall>>) =>
    (await db.select().from(admissions).where(eq(admissions.legId, call.plan.legId)))[0];
  async function expectCallerKept(call: Awaited<ReturnType<typeof f.customerCall>>) {
    expect((await customerAdmission(call)).state).toBe("admitted");
    expect(await events("late_join.cleanup_requested")).toEqual([]);
    expect(await db.select().from(commands).where(and(dsql`desired_effect->>'kind' = 'leg.terminate-obsolete'`,
      dsql`desired_effect->>'legId' = ${call.plan.legId}`))).toEqual([]);
    await dispatch();
    expect(ended).not.toContain(CUSTOMER);
    expect((await db.select().from(interactions))[0].state).toBe("live");
  }

  it("transfer initiation: a repeated customer join is idempotent, not an obsolete leg", async () => {
    const s = await onCallWithB();
    await toB(s);
    expect((await db.select().from(interactions))[0].routingGeneration).toBe(2);
    ended.length = 0;
    await repeatCustomerJoin(s.call);
    await expectCallerKept(s.call);
    expect(await events("observation.quarantined")).toEqual([]);
  });

  it("failed-transfer return: a repeated customer join after the generation moves again keeps the caller", async () => {
    const s = await onCallWithB();
    await toB(s);
    expect(await declineOffer(f.worker.engine, ref(s.b, s.id))).toEqual({ status: "ok" });
    expect((await db.select().from(interactions))[0].routingGeneration).toBe(3);
    ended.length = 0;
    await repeatCustomerJoin(s.call);
    await expectCallerKept(s.call);
    // The return still lands, and the caller is still there for it.
    await f.answer(s.call, s.a, "CA" + "6".repeat(32));
    expect(await row()).toMatchObject({ returnState: "connected" });
    await repeatCustomerJoin(s.call);
    await expectCallerKept(s.call);
  });

  it("queue transfer: the next agent's generation does not make the caller's leg obsolete", async () => {
    const s = await onCallWithB();
    const [queue] = await db.select().from(queues);
    await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "queue", queueId: queue.id }, note: null });
    await originatorLeaves(s.call, s.joined.plan.legId);
    ended.length = 0;
    await repeatCustomerJoin(s.call);
    await expectCallerKept(s.call);
  });

  it("the executor fence refuses to terminate the live anchored caller, whatever the generation", async () => {
    const s = await onCallWithB();
    await toB(s);
    const scope = { tenantId: f.tenantId, clientId: "cli_calls", interactionId: s.id };
    const stray = await decide(f.worker.engine, d => queueTermination(d, scope, s.call.plan.legId));
    await expect(prepareSubmission(f.worker.engine, f.worker.gate.owner, stray.commandId, "{}")).rejects.toThrow("cleanup_leg_is_current");
    ended.length = 0;
    await dispatch();
    expect(ended).not.toContain(CUSTOMER);
  });
});

/**
 * The harness's `transfer-fail` on Telnyx (int_3EIyMc7yzuStNV1b):
 * Ann's join document was handed over, she transferred 3 s later, and her
 * join's confirmation was applied only after the transfer had moved the call
 * on — quarantined as a late join. Her first join stayed unsettled on the
 * caller's room, and the caller's entry visit was never answered. Bea never
 * answered; the return reached Ann, who took it. Then:
 *  - her return join was refused at the fence (`resource_execution_uncertain`,
 *    fenced out by her own first join, whose admission the transfer had
 *    withdrawn) and abandoned;
 *  - 10 s later the tick failed the return to the queue, and opening that visit
 *    beside the never-answered entry visit broke `queue_visits_one_waiting_idx`:
 *    the tick threw and the worker stopped, the caller on hold for 89 s.
 */
describe("7 Oct 2026 incident: the sender's join was never confirmed before she transferred", () => {
  beforeEach(async () => { f = await callFixture(); ended.length = 0; holds.length = 0; configureVoicemail("https://calls.test.invalid"); });
  const RETURN_LEG = "CA" + "6".repeat(32);

  async function returnAfterUnconfirmedJoin() {
    const call = await f.customerCall(CUSTOMER);
    const a = await f.agent("ann@example.com", "Ann"), b = await f.agent("bea@example.com", "Bea");
    const id = call.plan.interactionId;
    const accepted = await f.acceptOffer(ref(a, id));
    if (accepted.status !== "accepted") throw new Error(accepted.reason);
    const first = await f.connect(accepted.joinToken, a.agentSessionId, A_LEG);
    if (first.status !== "planned") throw new Error(first.reason);
    const r = await transferCall(f.worker.engine, { ...ref(a, id), target: { kind: "agent", userId: b.userId }, note: null });
    if (r.status !== "accepted") throw new Error(r.reason);
    // Her confirmation lands after the transfer: a late join (18:17:15).
    await f.conferenceEvent({ ...call.room, CallSid: A_LEG, ParticipantLabel: first.plan.legId, StatusCallbackEvent: "participant-join" });
    expect(await events("observation.quarantined")).toEqual([expect.objectContaining({ reason: "obsolete_or_late_join" })]);
    await originatorLeaves(call, first.plan.legId);
    await noteTransferAlerting(b.userId, [id]);
    await age("alerted_at", 20.5);
    await sweepTransfers(f.worker.engine);
    expect(await row()).toMatchObject({ state: "failed", failureCause: "no-answer", returnTarget: "originator", returnState: "offered" });
    const back = await f.acceptOffer(ref(a, id));
    if (back.status !== "accepted") throw new Error(back.reason);
    expect(await row()).toMatchObject({ returnState: "accepted" });
    // The state the tick met: her first join unsettled on the room, the entry visit still waiting.
    expect((await db.select().from(commands).where(eq(commands.id, first.commandId)))[0].state).toBe("submitted");
    expect((await db.select().from(queueVisits)).map(v => [v.cause, v.state])).toEqual([["entry", "waiting"]]);
    return { call, a, id, back, first };
  }

  it("her return join is not fenced out by her own first join, which the transfer withdrew: she reconnects and the caller is unheld", async () => {
    const s = await returnAfterUnconfirmedJoin();
    const rejoin = await f.connect(s.back.joinToken, s.a.agentSessionId, RETURN_LEG);
    expect(rejoin.status).toBe("planned");
    expect(await events("agent.join_abandoned")).toEqual([]);
    await f.conferenceEvent({ ...s.call.room, CallSid: RETURN_LEG, ParticipantLabel: rejoin.status === "planned" ? rejoin.plan.legId : "", StatusCallbackEvent: "participant-join" });
    expect(await row()).toMatchObject({ returnState: "connected" });
    await dispatch();
    expect(holds.at(-1)).toEqual({ callSid: CUSTOMER, hold: false });
    expect((await db.select().from(queueVisits)).map(v => [v.cause, v.state, v.exitReason])).toEqual([["entry", "left", "answered"]]);
    // Her first join keeps its own uncertainty, for the reconciler; nothing settled it on her behalf.
    expect((await db.select().from(commands).where(eq(commands.id, s.first.commandId)))[0].state).toBe("submitted");
  });

  it("a return that never connects: the tick does not throw; the caller goes back to the queue, age kept, and max wait still takes them to voicemail", async () => {
    const s = await returnAfterUnconfirmedJoin();
    await age("return_accepted_at", 11);
    await sweepTransfers(f.worker.engine); // threw `queue_visits_one_waiting_idx`: the worker stopped
    expect(await row()).toMatchObject({ returnState: "failed", returnFailureCause: "connect", returnVisitId: expect.stringMatching(/^qvs_/) });
    const visits = await db.select().from(queueVisits).orderBy(queueVisits.createdAt);
    expect(visits.map(v => [v.cause, v.state, v.exitReason])).toEqual([["entry", "left", "unknown"], ["transfer-return", "waiting", null]]);
    expect(visits[1].orderingAt?.getTime()).toBe(visits[0].enteredAt.getTime());
    expect((await events("queue.left")).at(-1)).toMatchObject({ visitId: visits[0].id, exitReason: "unknown", next: "transfer-return" });
    expect(await listOffers(f.tenantId, "usr_staff0xxxxxxxxxx")).toEqual([expect.objectContaining({ interactionId: s.id })]);
    await sql`UPDATE queue_visits SET entered_at = clock_timestamp() - interval '121 seconds' WHERE id = ${visits[1].id}`;
    await sweepQueueVisits(f.worker.engine);
    const sent: string[] = [];
    await dispatchRedirects(f.worker.engine, f.worker.gate, async ({ callSid }) => { sent.push(callSid); });
    expect(sent).toEqual([CUSTOMER]);
  });
});

describe("7 Oct 2026 incident: one item that throws never stops the tick; only lost authority does", () => {
  beforeEach(async () => { f = await callFixture(); ended.length = 0; holds.length = 0; configureVoicemail("https://calls.test.invalid"); });
  afterEach(async () => {
    await ownerSql`DROP TRIGGER IF EXISTS test_refuse_transfer_trg ON transfers`;
    await ownerSql`DROP FUNCTION IF EXISTS test_refuse_transfer()`;
  });

  it("a transfer whose decision throws is skipped and alerted once, the next one is still resolved, and a lost engine lease still stops it", async () => {
    const s = await onCallWithB();
    const first = await toB(s);
    const t = await f.customerCall("CA" + "3".repeat(32));
    const c = await f.agent("cal@example.com", "Cal"), d2 = await f.agent("dee@example.com", "Dee");
    const j2 = await f.answer(t, c, "CA" + "4".repeat(32));
    const second = await transferCall(f.worker.engine, { ...ref(c, t.plan.interactionId), target: { kind: "agent", userId: d2.userId }, note: null });
    if (second.status !== "accepted") throw new Error(second.reason);
    await originatorLeaves(t, j2.plan.legId);
    await sql`UPDATE transfers SET initiated_at = clock_timestamp() - interval '11 seconds'`;
    await ownerSql.unsafe(`CREATE FUNCTION test_refuse_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.id = '${first}' THEN RAISE EXCEPTION 'test_refused_decision'; END IF; RETURN NEW; END $$`);
    await ownerSql`CREATE TRIGGER test_refuse_transfer_trg BEFORE UPDATE ON transfers FOR EACH ROW EXECUTE FUNCTION test_refuse_transfer()`;
    expectTickFailure("transfer"); // on purpose: the sweep this test breaks
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await sweepTransfers(f.worker.engine);
      await sweepTransfers(f.worker.engine);
      expect((await db.select().from(transfers).where(eq(transfers.id, first)))[0].state).toBe("offered");
      expect((await db.select().from(transfers).where(eq(transfers.id, second.transferId)))[0]).toMatchObject({ state: "failed", failureCause: "setup" });
      expect(await events("alert.raised")).toEqual([{ kind: "tick_item_failed", sweep: "transfer", itemId: first, reason: expect.stringContaining("test_refused_decision"), repeat: 0 }]);
      expect(errors).toHaveBeenCalledTimes(1);
      await sql`UPDATE engine_leases SET state = 'stopped'`;
      await expect(sweepTransfers(f.worker.engine)).rejects.toThrow("engine_lease_lost");
    } finally { errors.mockRestore(); }
  });
});

/** Review EB: the incident fix's own gaps — A1 (a withdrawn join landing late), B1–B3 (one failing item). */
describe("review EB A1: a target whose join was withdrawn at the connect timeout can still land", () => {
  beforeEach(async () => { f = await callFixture(); ended.length = 0; holds.length = 0; configureVoicemail("https://calls.test.invalid"); });
  const RETURN_LEG = "CA" + "6".repeat(32);

  /** A transfers to B; B accepts and fetches her join document; its callback never comes before the 10 s connect timer; the return goes to A, who takes it. */
  async function withdrawnTargetThenReturn() {
    const s = await onCallWithB();
    await toB(s);
    await noteTransferAlerting(s.b.userId, [s.id]);
    const accepted = await f.acceptOffer(ref(s.b, s.id));
    if (accepted.status !== "accepted") throw new Error(accepted.reason);
    const bJoin = await f.connect(accepted.joinToken, s.b.agentSessionId, B_LEG);
    if (bJoin.status !== "planned") throw new Error(bJoin.reason);
    await age("accepted_at", 10.5);
    await sweepTransfers(f.worker.engine);
    expect(await row()).toMatchObject({ state: "failed", failureCause: "connect", returnTarget: "originator", returnState: "offered" });
    const back = await f.acceptOffer(ref(s.a, s.id));
    if (back.status !== "accepted") throw new Error(back.reason);
    const rejoin = await f.connect(back.joinToken, s.a.agentSessionId, RETURN_LEG);
    if (rejoin.status !== "planned") throw new Error(rejoin.reason);
    return { ...s, bJoin, rejoin };
  }
  async function thenBothLand(s: Awaited<ReturnType<typeof withdrawnTargetThenReturn>>) {
    // B's join lands late (inside its own effect deadline), after A's return join was sent.
    await f.conferenceEvent({ ...s.call.room, CallSid: B_LEG, ParticipantLabel: s.bJoin.plan.legId, StatusCallbackEvent: "participant-join" });
    expect(await events("observation.quarantined")).toEqual([expect.objectContaining({ reason: "obsolete_or_late_join" })]);
    expect((await db.select().from(commands).where(eq(commands.id, s.rejoin.commandId)))[0].quarantinedAt).toBeNull();
    await f.conferenceEvent({ ...s.call.room, CallSid: RETURN_LEG, ParticipantLabel: s.rejoin.plan.legId, StatusCallbackEvent: "participant-join" });
    expect(await row()).toMatchObject({ returnState: "connected" });
    // One agent on the call — A — and nobody else is offered it.
    const admitted = await db.select().from(admissions).where(and(eq(admissions.role, "agent"), eq(admissions.state, "admitted")));
    expect(admitted.map(a => a.legId)).toEqual([s.rejoin.plan.legId]);
    expect(await listOffers(f.tenantId, "usr_staff0xxxxxxxxxx")).toEqual([]);
    await dispatch();
    expect(holds.at(-1)).toEqual({ callSid: CUSTOMER, hold: false });
  }

  it("the reclaim ends her leg; her late join quarantines nothing of A's: A's return join stands, and only A is on the call", async () => {
    const s = await withdrawnTargetThenReturn();
    expect(await events("agent.withdrawn_leg_terminating")).toEqual([expect.objectContaining({ legId: s.bJoin.plan.legId })]);
    ended.length = 0;
    await dispatch();
    expect(ended).toEqual([B_LEG]);
    await thenBothLand(s);
    // Her leg's termination was already queued: the late join's cleanup has nothing to add.
    expect(await events("late_join.cleanup_requested")).toEqual([]);
  });

  it("with no termination to find, the late join's own cleanup still touches only her leg, never A's join to the same room", async () => {
    const s = await withdrawnTargetThenReturn();
    await sql`DELETE FROM commands WHERE desired_effect->>'kind' = 'leg.terminate-obsolete' AND desired_effect->>'legId' = ${s.bJoin.plan.legId}`;
    await thenBothLand(s);
    expect(await events("late_join.cleanup_requested")).toEqual([expect.objectContaining({ legId: s.bJoin.plan.legId })]);
    expect(ended).toContain(B_LEG);
  });

  it("max wait cancelling the group ends an unconfirmed agent's leg too", async () => {
    const call = await f.customerCall(CUSTOMER);
    const a = await f.agent("ann@example.com", "Ann");
    const accepted = await f.acceptOffer(ref(a, call.plan.interactionId));
    if (accepted.status !== "accepted") throw new Error(accepted.reason);
    const joining = await f.connect(accepted.joinToken, a.agentSessionId, A_LEG);
    if (joining.status !== "planned") throw new Error(joining.reason);
    // Past max wait + grace + the join-confirmation bound: the visit times out and withdraws her.
    await sql`UPDATE queue_visits SET entered_at = clock_timestamp() - interval '1 hour', accepted_at = NULL`;
    await sweepQueueVisits(f.worker.engine);
    expect((await events("queue.left")).at(-1)).toMatchObject({ exitReason: "timed-out", withdrawnAdmissions: [joining.plan.admissionId] });
    await dispatch();
    expect(ended).toEqual([A_LEG]);
  });
});

describe("review EB B1–B3: one failing item never misorders a call, nor sits silently", () => {
  beforeEach(async () => { f = await callFixture(); ended.length = 0; holds.length = 0; configureVoicemail("https://calls.test.invalid"); });
  afterEach(async () => {
    await ownerSql`DROP TRIGGER IF EXISTS test_refuse_trg ON operations`;
    await ownerSql`DROP TRIGGER IF EXISTS test_refuse_trg ON observations`;
    await ownerSql`DROP TRIGGER IF EXISTS test_refuse_transfer_trg ON transfers`;
    await ownerSql`DROP FUNCTION IF EXISTS test_refuse()`;
    await ownerSql`DROP FUNCTION IF EXISTS test_refuse_transfer()`;
  });

  it("B1: an agent's join that fails to apply holds back her hang-up behind it — never 'lost before join'; once it applies the caller was answered", async () => {
    const call = await f.customerCall(CUSTOMER);
    const a = await f.agent("ann@example.com", "Ann");
    const accepted = await f.acceptOffer(ref(a, call.plan.interactionId));
    if (accepted.status !== "accepted") throw new Error(accepted.reason);
    const joining = await f.connect(accepted.joinToken, a.agentSessionId, A_LEG);
    if (joining.status !== "planned") throw new Error(joining.reason);
    await ownerSql.unsafe(`CREATE FUNCTION test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.id = '${joining.plan.operationId}' AND NEW.state = 'effected' THEN RAISE EXCEPTION 'test_refused_join'; END IF; RETURN NEW; END $$`);
    await ownerSql`CREATE TRIGGER test_refuse_trg BEFORE UPDATE ON operations FOR EACH ROW EXECUTE FUNCTION test_refuse()`;
    expectTickFailure("observation"); // on purpose: the sweep this test breaks
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await f.conferenceEvent({ ...call.room, CallSid: A_LEG, ParticipantLabel: joining.plan.legId, StatusCallbackEvent: "participant-join" });
      await f.callStatus(A_LEG, "completed"); // her leg ends; its observation follows the failed join
    } finally { errors.mockRestore(); }
    expect(await events("agent.lost_before_join")).toEqual([]);
    expect(await events("leg.ended")).toEqual([]);
    await ownerSql`DROP TRIGGER test_refuse_trg ON operations`;
    await correlateInbox(f.worker.engine);
    expect(await events("agent.lost_before_join")).toEqual([]);
    expect(await events("observation.quarantined")).toEqual([]);
    const visits = await db.select().from(queueVisits).orderBy(queueVisits.createdAt);
    expect(visits.map(v => [v.cause, v.state, v.exitReason])).toEqual([["entry", "left", "answered"], ["rescue", "waiting", null]]);
    expect(await events("interaction.orphaned")).toHaveLength(1);
  });

  it("B2: a stranded receipt that cannot be normalized is skipped and alerted; the receipts after it still normalize, and it does once it can", async () => {
    const call = await f.customerCall(CUSTOMER);
    const a = await f.agent("ann@example.com", "Ann");
    const accepted = await f.acceptOffer(ref(a, call.plan.interactionId));
    if (accepted.status !== "accepted") throw new Error(accepted.reason);
    const joining = await f.connect(accepted.joinToken, a.agentSessionId, A_LEG);
    if (joining.status !== "planned") throw new Error(joining.reason);
    await ownerSql.unsafe(`CREATE FUNCTION test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.leg_id = '${joining.plan.legId}' AND NEW.type = 'member.joined' THEN RAISE EXCEPTION 'test_refused_receipt'; END IF; RETURN NEW; END $$`);
    await ownerSql`CREATE TRIGGER test_refuse_trg BEFORE INSERT ON observations FOR EACH ROW EXECUTE FUNCTION test_refuse()`;
    // The intake's own normalization fails: the receipt stays pending, with no observation.
    await expect(f.conferenceEvent({ ...call.room, CallSid: A_LEG, ParticipantLabel: joining.plan.legId, StatusCallbackEvent: "participant-join" }))
      .rejects.toThrow();
    const { normalizePendingConferenceReceipts } = await import("@/lib/driver/twilio/conference-observation");
    const each = (sweep: string, itemId: string, work: () => Promise<unknown>) => tickItem(f.worker.engine, sweep, itemId, work);
    expectTickFailure("normalize:conference"); // on purpose: the sweep this test breaks
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // Rejected before review EB B2 — every tick, the incident's crash-loop.
      await normalizePendingConferenceReceipts(process.env.TWILIO_ACCOUNT_SID!, each);
      await normalizePendingConferenceReceipts(process.env.TWILIO_ACCOUNT_SID!, each);
    } finally { errors.mockRestore(); }
    expect(await events("alert.raised")).toEqual([expect.objectContaining({ kind: "tick_item_failed", sweep: "normalize:conference",
      reason: expect.stringContaining("test_refused_receipt") })]);
    await ownerSql`DROP TRIGGER test_refuse_trg ON observations`;
    await normalizePendingConferenceReceipts(process.env.TWILIO_ACCOUNT_SID!, each);
    await correlateInbox(f.worker.engine);
    expect((await db.select().from(queueVisits)).map(v => [v.cause, v.state, v.exitReason])).toEqual([["entry", "left", "answered"]]);
  });

  it("B3: an item that keeps failing is alerted again on a bounded cadence and at once on a new reason, and a caller it holds pages caller_stranded once", async () => {
    const s = await onCallWithB();
    const id = await toB(s);
    await sql`UPDATE transfers SET initiated_at = clock_timestamp() - interval '11 seconds'`;
    const refuse = (message: string) => ownerSql.unsafe(`CREATE OR REPLACE FUNCTION test_refuse_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.id = '${id}' THEN RAISE EXCEPTION '${message}'; END IF; RETURN NEW; END $$`);
    await refuse("test_refused_decision");
    await ownerSql`CREATE TRIGGER test_refuse_transfer_trg BEFORE UPDATE ON transfers FOR EACH ROW EXECUTE FUNCTION test_refuse_transfer()`;
    const alerts = async () => (await db.select().from(callEvents).where(eq(callEvents.type, "alert.raised")).orderBy(callEvents.logPosition))
      .map(e => ({ ...e.payload, interactionId: e.interactionId }) as Record<string, unknown>);
    const older = (seconds: number) => rewriteLog(tx => tx`UPDATE call_events SET recorded_at = recorded_at - ${seconds} * interval '1 second' WHERE type = 'alert.raised'`);
    expectTickFailure("transfer"); // on purpose: the sweep this test breaks
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (let i = 0; i < 5; i++) await sweepTransfers(f.worker.engine);
      // Once, scoped to the call; the next failures inside the window are retried quietly.
      expect(await alerts()).toEqual([{ kind: "tick_item_failed", sweep: "transfer", itemId: id, reason: expect.stringContaining("test_refused_decision"),
        repeat: 0, interactionId: s.id }]);
      expect(errors).toHaveBeenCalledTimes(1);
      // A minute on, still failing, the caller still on hold: the page — once.
      await older(61);
      await sweepTransfers(f.worker.engine);
      await sweepTransfers(f.worker.engine);
      expect((await alerts()).map(a => a.kind)).toEqual(["tick_item_failed", "caller_stranded"]);
      expect((await alerts())[1]).toMatchObject({ reason: "tick_item_failing", sweep: "transfer", itemId: id, interactionId: s.id, failingSince: expect.any(String) });
      // Past the re-alert window: alerted again, with the count and since when.
      await older(300);
      await sweepTransfers(f.worker.engine);
      await sweepTransfers(f.worker.engine);
      expect((await alerts()).map(a => [a.kind, a.repeat])).toEqual([["tick_item_failed", 0], ["caller_stranded", undefined], ["tick_item_failed", 1]]);
      // A different failure of the same item is news (review EB C4).
      await refuse("test_refused_otherwise");
      await sweepTransfers(f.worker.engine);
      expect((await alerts()).at(-1)).toMatchObject({ kind: "tick_item_failed", repeat: 2, reason: expect.stringContaining("test_refused_otherwise") });
      expect((await alerts()).filter(a => a.kind === "caller_stranded")).toHaveLength(1);
    } finally { errors.mockRestore(); }
  });
});
