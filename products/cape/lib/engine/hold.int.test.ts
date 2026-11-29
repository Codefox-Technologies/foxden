import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql as dsql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { callEvents, interactions } from "@/lib/db/schema/engine";
import { commands } from "@/lib/db/schema/executor";
import { holdSpans } from "@/lib/db/schema/hold-transfer";
import { dispatchCleanup, dispatchHolds } from "@/lib/executor/cleanup";
import { callDetail } from "@/lib/calls/query";
import { account, callFixture, conferenceSid } from "@/lib/test/calls";
import { claimSession, hangUp } from "./agent";
import { holdCall, sweepHoldCaps } from "./hold";
import { transferCall } from "./transfer";
import { agentHold } from "@/lib/agent/session";
import { operations } from "@/lib/db/schema/executor";
import { admissions } from "@/lib/db/schema/engine";
import { and } from "drizzle-orm";

const AGENT = "CA" + "9".repeat(32), CUSTOMER = "CA" + "1".repeat(32);
let f: Awaited<ReturnType<typeof callFixture>>;
const holds: Array<{ callSid: string; hold: boolean }> = [];
const send = async (h: { callSid: string; hold: boolean }) => { holds.push({ callSid: h.callSid, hold: h.hold }); };
const holdCmds = () => db.select().from(commands).where(dsql`desired_effect->>'kind' = 'member.hold'`);
const types = async () => (await db.select().from(callEvents).orderBy(callEvents.logPosition)).map(e => e.type);

async function onCall() {
  const call = await f.customerCall(CUSTOMER);
  const a = await f.agent("ann@example.com", "Ann");
  const joined = await f.answer(call, a, AGENT);
  return { call, a, joined, ref: { userId: a.userId, agentSessionId: a.agentSessionId, generation: a.generation, interactionId: call.plan.interactionId } };
}

describe("M1 slice 3: the agent's hold", () => {
  beforeEach(async () => { f = await callFixture(); holds.length = 0; });

  it("holds and resumes the caller through the executor, and records one confirmed span", async () => {
    const { call, ref } = await onCall();
    expect(await holdCall(f.worker.engine, { ...ref, hold: true })).toEqual({ status: "ok", held: true });
    // Idempotent: a second Hold commits nothing.
    expect(await holdCall(f.worker.engine, { ...ref, hold: true })).toEqual({ status: "ok", held: true });
    expect(await holdCmds()).toHaveLength(1);
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    expect(holds).toEqual([{ callSid: CUSTOMER, hold: true }]);
    let [span] = await db.select().from(holdSpans);
    expect(span).toMatchObject({ cause: "agent", requestedBySessionId: ref.agentSessionId, heldConfirmedAt: null, closedAt: null });
    await f.conferenceEvent({ ...call.room, CallSid: CUSTOMER, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-hold" });
    [span] = await db.select().from(holdSpans);
    expect(span.heldConfirmedAt).toBeInstanceOf(Date);

    expect(await holdCall(f.worker.engine, { ...ref, hold: false })).toEqual({ status: "ok", held: false });
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    expect(holds.at(-1)).toEqual({ callSid: CUSTOMER, hold: false });
    await f.conferenceEvent({ ...call.room, CallSid: CUSTOMER, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-unhold" });
    [span] = await db.select().from(holdSpans);
    expect(span).toMatchObject({ closeReason: "unheld", unheldConfirmedAt: expect.any(Date) });
    expect(await types()).toEqual(expect.arrayContaining(["hold.requested", "hold.started", "hold.resume_requested", "hold.ended"]));
    const ended = (await db.select().from(callEvents).where(eq(callEvents.type, "hold.ended")))[0];
    expect(ended.payload).toMatchObject({ reason: "unheld", heldMs: expect.any(Number), heldMsBasis: "engine-applied" });
    // The call detail timeline carries the hold entries.
    const detail = await callDetail({ id: ref.userId, role: "member" }, call.plan.interactionId);
    expect(detail!.timeline.map(t => t.type)).toEqual(expect.arrayContaining(["hold.requested", "hold.started", "hold.ended"]));
    // A second hold opens a second span.
    await holdCall(f.worker.engine, { ...ref, hold: true });
    expect(await db.select().from(holdSpans)).toHaveLength(2);
    void conferenceSid; void account;
  });

  it("refuses a stale session, another agent, and a call that has ended", async () => {
    const { call, ref } = await onCall();
    const other = await f.agent("bob@example.com");
    expect(await holdCall(f.worker.engine, { ...ref, generation: ref.generation + 1, hold: true })).toEqual({ status: "refused", reason: "stale_session" });
    expect(await holdCall(f.worker.engine, { ...other, interactionId: call.plan.interactionId, hold: true })).toEqual({ status: "refused", reason: "not_your_call" });
    await f.conferenceEvent({ ...call.room, StatusCallbackEvent: "conference-end" });
    expect(await holdCall(f.worker.engine, { ...ref, hold: true })).toEqual({ status: "refused", reason: "call_ended" });
    expect(await holdCmds()).toHaveLength(0);
  });

  it("a hang-up while held still ends the call, and the span closes with it", async () => {
    const { call, ref } = await onCall();
    await holdCall(f.worker.engine, { ...ref, hold: true });
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await f.conferenceEvent({ ...call.room, CallSid: CUSTOMER, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-hold" });
    expect(await hangUp(f.worker.engine, ref)).toEqual({ status: "ended" });
    const ended: string[] = [];
    await dispatchCleanup(f.worker.engine, f.worker.gate, async ({ callSid }) => { ended.push(callSid); });
    expect(ended).toEqual([CUSTOMER]);
    // Twilio ends the customer's leg; CL-1 ends the room with it.
    await f.conferenceEvent({ ...call.room, CallSid: CUSTOMER, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-leave" });
    await f.conferenceEvent({ ...call.room, StatusCallbackEvent: "conference-end" });
    expect((await db.select().from(interactions))[0].state).toBe("closed");
    const [span] = await db.select().from(holdSpans);
    expect(span).toMatchObject({ closeReason: "call-ended", heldConfirmedAt: expect.any(Date) });
  });

  it("the caller hanging up while held closes the call and the span", async () => {
    const { call, ref } = await onCall();
    await holdCall(f.worker.engine, { ...ref, hold: true });
    await f.callStatus(CUSTOMER, "completed");
    expect((await db.select().from(interactions))[0].state).toBe("closed");
    expect((await db.select().from(holdSpans))[0].closeReason).toBe("call-ended");
    // The pending hold is refused at the fence: the call is over.
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    expect(holds).toEqual([]);
  });

  it("a hold confirmed after the call ended does not reopen the span", async () => {
    const { call, ref } = await onCall();
    await holdCall(f.worker.engine, { ...ref, hold: true });
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await f.conferenceEvent({ ...call.room, StatusCallbackEvent: "conference-end" });
    await f.conferenceEvent({ ...call.room, CallSid: CUSTOMER, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-hold" });
    const [span] = await db.select().from(holdSpans);
    expect(span).toMatchObject({ closeReason: "call-ended", heldConfirmedAt: null });
    expect(await types()).toContain("hold.confirmed_after_end");
    expect((await db.select().from(callEvents).where(eq(callEvents.type, "hold.ended")))[0].payload).toMatchObject({ heldMs: null });
  });
});

/**
 * Review 1b I4, orchestrator ruling: the 1-hour cap applies to every held caller with an agent on the call,
 * whatever put them on hold (agent, re-attach, transfer). An agent's Hold on a span still open adopts it: the dial
 * counts from when the caller actually went on hold, and "confirmed" is that span's confirmation.
 */
describe("EC 1b: an agent's Hold on a hold span that is still open", () => {
  beforeEach(async () => { f = await callFixture(); holds.length = 0; });
  const capped = async () => (await db.select().from(callEvents).where(eq(callEvents.type, "hold.capped"))).map(e => e.payload);
  // Counted on the database clock while the test runs, so allow a few seconds of test time.
  const counting = (from: number) => ({ state: "confirmed", capInSeconds: expect.toSatisfy((n: number) => n <= from && n > from - 5) });
  const holdConfirmed = (call: Awaited<ReturnType<typeof f.customerCall>>) =>
    f.conferenceEvent({ ...call.room, CallSid: CUSTOMER, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-hold" });

  it("within 2 s of taking a transferred call: the transfer's hold is adopted, confirmed, counted from the transfer, and capped", async () => {
    const call = await f.customerCall(CUSTOMER);
    const a = await f.agent("ann@example.com", "Ann"), b = await f.agent("bea@example.com", "Bea");
    const aJoined = await f.answer(call, a, AGENT);
    const t = await transferCall(f.worker.engine, { userId: a.userId, agentSessionId: a.agentSessionId, generation: a.generation, interactionId: call.plan.interactionId,
      target: { kind: "agent", userId: b.userId }, note: null });
    expect(t.status).toBe("accepted");
    await dispatchCleanup(f.worker.engine, f.worker.gate, async () => {});
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await holdConfirmed(call);
    await f.conferenceEvent({ ...call.room, CallSid: AGENT, ParticipantLabel: aJoined.plan.legId, StatusCallbackEvent: "participant-leave" });
    await db.execute(dsql`UPDATE hold_spans SET requested_at = requested_at - interval '30 seconds'`);
    await f.answer(call, b, "CA" + "8".repeat(32)); // the transfer completes: its unhold is requested, not yet confirmed
    expect((await db.select().from(holdSpans))[0]).toMatchObject({ cause: "transfer", unholdRequestedAt: expect.any(Date), closedAt: null });
    // B presses Hold before the transfer's unhold is confirmed.
    expect(await holdCall(f.worker.engine, { userId: b.userId, agentSessionId: b.agentSessionId, generation: b.generation, interactionId: call.plan.interactionId, hold: true }))
      .toEqual({ status: "ok", held: true });
    expect(await db.select().from(holdSpans)).toHaveLength(1);
    expect(await agentHold(b.agentSessionId)).toEqual(counting(3570));
    expect(await agentHold(a.agentSessionId)).toBeNull();
    await db.execute(dsql`UPDATE hold_spans SET requested_at = requested_at - interval '1 hour'`);
    await sweepHoldCaps(f.worker.engine);
    expect(await capped()).toEqual([expect.objectContaining({ reason: "hold_cap_reached" })]);
  });

  it("after a re-attach: the re-attach hold is adopted and confirmed; and it is capped once the agent is back on the call", async () => {
    const call = await f.customerCall(CUSTOMER);
    const a = await f.agent("ann@example.com", "Ann");
    const first = await f.answer(call, a, AGENT);
    await f.conferenceEvent({ ...call.room, CallSid: AGENT, ParticipantLabel: first.plan.legId, StatusCallbackEvent: "participant-leave" });
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await holdConfirmed(call);
    // No agent on the call: the re-attach rails (and max wait) bound the caller, not the cap.
    await db.execute(dsql`UPDATE hold_spans SET requested_at = requested_at - interval '2 hours'`);
    await sweepHoldCaps(f.worker.engine);
    expect(await capped()).toEqual([]);
    await db.execute(dsql`UPDATE hold_spans SET requested_at = clock_timestamp() - interval '20 seconds'`);
    const s2 = await claimSession(f.worker.engine, a.userId, null);
    await f.answer(call, { userId: a.userId, ...s2 }, "CA" + "4".repeat(32)); // the re-join requests the unhold
    expect((await db.select().from(holdSpans))[0]).toMatchObject({ cause: "reattach", unholdRequestedAt: expect.any(Date), closedAt: null });
    expect((await holdCall(f.worker.engine, { userId: a.userId, ...s2, interactionId: call.plan.interactionId, hold: true })).status).toBe("ok");
    expect(await agentHold(s2.agentSessionId)).toEqual(counting(3580));
    await db.execute(dsql`UPDATE hold_spans SET requested_at = requested_at - interval '1 hour'`);
    await sweepHoldCaps(f.worker.engine);
    expect(await capped()).toEqual([expect.objectContaining({ reason: "hold_cap_reached" })]);
    expect((await db.select().from(admissions).where(and(eq(admissions.role, "agent"), eq(admissions.state, "admitted"))))).toEqual([]);
  });

  it("a re-attach hold whose unhold failed, with the agent back on the call, is capped at the hour", async () => {
    const call = await f.customerCall(CUSTOMER);
    const a = await f.agent("ann@example.com", "Ann");
    const first = await f.answer(call, a, AGENT);
    await f.conferenceEvent({ ...call.room, CallSid: AGENT, ParticipantLabel: first.plan.legId, StatusCallbackEvent: "participant-leave" });
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await holdConfirmed(call);
    const s2 = await claimSession(f.worker.engine, a.userId, null);
    await f.answer(call, { userId: a.userId, ...s2 }, "CA" + "4".repeat(32));
    await db.update(operations).set({ state: "failed", failureReason: "test: provider refused the unhold" }).where(eq(operations.kind, "unhold-customer"));
    await db.execute(dsql`UPDATE hold_spans SET requested_at = requested_at - interval '61 minutes'`);
    await sweepHoldCaps(f.worker.engine);
    expect(await capped()).toEqual([expect.objectContaining({ reason: "hold_cap_reached" })]);
  });

  it("after a failed unhold: Hold again reports the open span, confirmed, still counting from when the caller went on hold", async () => {
    const { call, ref } = await onCall();
    await holdCall(f.worker.engine, { ...ref, hold: true });
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await holdConfirmed(call);
    expect((await holdCall(f.worker.engine, { ...ref, hold: false })).status).toBe("ok");
    expect(await agentHold(ref.agentSessionId)).toBeNull(); // being resumed: no dial
    await db.update(operations).set({ state: "failed", failureReason: "test: provider refused the unhold" }).where(eq(operations.kind, "unhold-customer"));
    await db.execute(dsql`UPDATE hold_spans SET requested_at = requested_at - interval '10 minutes'`);
    expect((await holdCall(f.worker.engine, { ...ref, hold: true })).status).toBe("ok");
    expect(await agentHold(ref.agentSessionId)).toEqual(counting(3000));
  });
});


/**
 * Reliability A (flake-device-token run 5): the agent pressed Hold in the first instant of a call — browser
 * connected, Hold clicked, and only then the agent's `member.joined` applied. The join's "lift a standing hold" step
 * (SP-4, meant for a re-attach or transfer hold) took the agent's own Hold for one and unheld the caller: silently,
 * on the provider, with the console told it was held. The agent's explicit Hold on the admission that is joining wins.
 */
describe("reliability A: Hold pressed before the agent's join is applied", () => {
  beforeEach(async () => { f = await callFixture(); holds.length = 0; });
  const holdConfirmed = (call: Awaited<ReturnType<typeof f.customerCall>>) =>
    f.conferenceEvent({ ...call.room, CallSid: CUSTOMER, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-hold" });
  /** Accept and join decided (the browser's leg is connecting), but no `member.joined` yet. */
  async function connecting(call: Awaited<ReturnType<typeof f.customerCall>>, a: { userId: string; agentSessionId: string; generation: number }, callSid: string) {
    const accepted = await f.acceptOffer({ ...a, interactionId: call.plan.interactionId });
    if (accepted.status !== "accepted") throw new Error(accepted.reason);
    const joined = await f.connect(accepted.joinToken, a.agentSessionId, callSid);
    if (joined.status !== "planned") throw new Error(joined.reason);
    return { joined, confirm: () => f.conferenceEvent({ ...call.room, CallSid: callSid, ParticipantLabel: joined.plan.legId, StatusCallbackEvent: "participant-join" }) };
  }

  it("the hold still unsent when the join lands: only Hold=true goes out, and the caller stays held", async () => {
    const call = await f.customerCall(CUSTOMER);
    const a = await f.agent("ann@example.com", "Ann");
    const { confirm } = await connecting(call, a, AGENT);
    const ref = { userId: a.userId, agentSessionId: a.agentSessionId, generation: a.generation, interactionId: call.plan.interactionId };
    expect(await holdCall(f.worker.engine, { ...ref, hold: true })).toEqual({ status: "ok", held: true });
    await confirm();
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    expect(holds).toEqual([{ callSid: CUSTOMER, hold: true }]);
    expect((await holdCmds()).map(c => [c.desiredEffect.hold, c.state])).toEqual([[true, "accepted"]]);
    const seen = await types();
    expect(seen).not.toContain("customer.unhold_requested");
    expect(seen).not.toContain("customer.hold_superseded");
    expect(seen).toContain("hold.kept_on_join");
    await holdConfirmed(call);
    expect(await agentHold(a.agentSessionId)).toMatchObject({ state: "confirmed" });
    expect((await db.select().from(holdSpans))[0]).toMatchObject({ cause: "agent", requestedBySessionId: a.agentSessionId, closedAt: null, unholdRequestedAt: null });
    // Resume is the agent's, and still works.
    expect(await holdCall(f.worker.engine, { ...ref, hold: false })).toEqual({ status: "ok", held: false });
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    expect(holds.at(-1)).toEqual({ callSid: CUSTOMER, hold: false });
  });

  it("the hold already sent and confirmed when the join lands: the join sends nothing", async () => {
    const call = await f.customerCall(CUSTOMER);
    const a = await f.agent("ann@example.com", "Ann");
    const { confirm } = await connecting(call, a, AGENT);
    expect((await holdCall(f.worker.engine, { userId: a.userId, agentSessionId: a.agentSessionId, generation: a.generation, interactionId: call.plan.interactionId, hold: true })).status).toBe("ok");
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await holdConfirmed(call);
    await confirm();
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    expect(holds).toEqual([{ callSid: CUSTOMER, hold: true }]);
    expect(await agentHold(a.agentSessionId)).toMatchObject({ state: "confirmed" });
  });

  it("a transferee who presses Hold before her join lands keeps the caller on the transfer's hold (adopted), not unheld", async () => {
    const call = await f.customerCall(CUSTOMER);
    const a = await f.agent("ann@example.com", "Ann"), b = await f.agent("bea@example.com", "Bea");
    const aJoined = await f.answer(call, a, AGENT);
    expect((await transferCall(f.worker.engine, { userId: a.userId, agentSessionId: a.agentSessionId, generation: a.generation,
      interactionId: call.plan.interactionId, target: { kind: "agent", userId: b.userId }, note: null })).status).toBe("accepted");
    await dispatchCleanup(f.worker.engine, f.worker.gate, async () => {});
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await holdConfirmed(call);
    await f.conferenceEvent({ ...call.room, CallSid: AGENT, ParticipantLabel: aJoined.plan.legId, StatusCallbackEvent: "participant-leave" });
    const { confirm } = await connecting(call, b, "CA" + "8".repeat(32));
    expect(await holdCall(f.worker.engine, { userId: b.userId, agentSessionId: b.agentSessionId, generation: b.generation, interactionId: call.plan.interactionId, hold: true }))
      .toEqual({ status: "ok", held: true });
    await confirm();
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    expect(holds).toEqual([{ callSid: CUSTOMER, hold: true }]);
    expect(await types()).not.toContain("customer.unhold_requested");
    expect((await db.select().from(holdSpans))[0]).toMatchObject({ cause: "transfer", closedAt: null, unholdRequestedAt: null });
    expect(await agentHold(b.agentSessionId)).toMatchObject({ state: "confirmed" });
  });

  it("guard: a caller the sender held and then transferred is unheld by the transferee's join (she pressed nothing)", async () => {
    const call = await f.customerCall(CUSTOMER);
    const a = await f.agent("ann@example.com", "Ann"), b = await f.agent("bea@example.com", "Bea");
    const aJoined = await f.answer(call, a, AGENT);
    expect((await holdCall(f.worker.engine, { userId: a.userId, agentSessionId: a.agentSessionId, generation: a.generation, interactionId: call.plan.interactionId, hold: true })).status).toBe("ok");
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await holdConfirmed(call);
    expect((await transferCall(f.worker.engine, { userId: a.userId, agentSessionId: a.agentSessionId, generation: a.generation,
      interactionId: call.plan.interactionId, target: { kind: "agent", userId: b.userId }, note: null })).status).toBe("accepted");
    await dispatchCleanup(f.worker.engine, f.worker.gate, async () => {});
    await f.conferenceEvent({ ...call.room, CallSid: AGENT, ParticipantLabel: aJoined.plan.legId, StatusCallbackEvent: "participant-leave" });
    await f.answer(call, b, "CA" + "8".repeat(32));
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    expect(holds).toEqual([{ callSid: CUSTOMER, hold: true }, { callSid: CUSTOMER, hold: false }]);
    expect(await types()).not.toContain("hold.kept_on_join");
  });

  it("guard: an agent who held, lost her leg and re-attached (same console) has the caller unheld on her return, as before", async () => {
    const call = await f.customerCall(CUSTOMER);
    const a = await f.agent("ann@example.com", "Ann");
    const first = await f.answer(call, a, AGENT);
    expect((await holdCall(f.worker.engine, { userId: a.userId, agentSessionId: a.agentSessionId, generation: a.generation, interactionId: call.plan.interactionId, hold: true })).status).toBe("ok");
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await holdConfirmed(call);
    await f.conferenceEvent({ ...call.room, CallSid: AGENT, ParticipantLabel: first.plan.legId, StatusCallbackEvent: "participant-leave" });
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await f.answer(call, a, "CA" + "4".repeat(32));
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    expect(holds.at(-1)).toEqual({ callSid: CUSTOMER, hold: false });
  });
});

/**
 * Review F5 (screens I1): a Hold the provider never takes was shown to the agent as "the caller hears hold music" for as
 * long as the call lasted, and a Resume that never took as a live call. The status read now says when the latest hold
 * or resume on her call failed, so the console can drop the hold (or bring it back) and say so.
 */
describe("review F5: the agent is told when her Hold or Resume did not take", () => {
  beforeEach(async () => { f = await callFixture(); holds.length = 0; });
  const fail = (kind: "hold-customer" | "unhold-customer") =>
    db.update(operations).set({ state: "failed", failureReason: "effect_deadline_exceeded" }).where(eq(operations.kind, kind));
  const holdConfirmed = (call: Awaited<ReturnType<typeof f.customerCall>>) =>
    f.conferenceEvent({ ...call.room, CallSid: CUSTOMER, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-hold" });

  it("a Hold that failed at the provider reads failed, not requested; Hold again asks again", async () => {
    const { ref } = await onCall();
    await holdCall(f.worker.engine, { ...ref, hold: true });
    expect(await agentHold(ref.agentSessionId)).toMatchObject({ state: "requested" });
    await fail("hold-customer");
    expect(await agentHold(ref.agentSessionId)).toEqual({ state: "failed", failed: "hold" });
    expect(await holdCall(f.worker.engine, { ...ref, hold: true })).toEqual({ status: "ok", held: true });
    expect(await agentHold(ref.agentSessionId)).toMatchObject({ state: "requested" });
  });

  it("a Hold the provider confirmed after all is held, whatever its operation says", async () => {
    const { call, ref } = await onCall();
    await holdCall(f.worker.engine, { ...ref, hold: true });
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await holdConfirmed(call);
    await fail("hold-customer");
    expect(await agentHold(ref.agentSessionId)).toMatchObject({ state: "confirmed" });
  });

  it("a Resume that failed reads failed (the caller may still be held), with the hold's own count; Resume again asks again", async () => {
    const { call, ref } = await onCall();
    await holdCall(f.worker.engine, { ...ref, hold: true });
    await dispatchHolds(f.worker.engine, f.worker.gate, send);
    await holdConfirmed(call);
    await holdCall(f.worker.engine, { ...ref, hold: false });
    expect(await agentHold(ref.agentSessionId)).toBeNull(); // being resumed: no dial
    await fail("unhold-customer");
    expect(await agentHold(ref.agentSessionId)).toEqual({ state: "failed", failed: "resume", confirmed: true, capInSeconds: expect.toSatisfy((n: number) => n <= 3600 && n > 3590) });
    expect(await holdCall(f.worker.engine, { ...ref, hold: false })).toEqual({ status: "ok", held: false });
    expect(await agentHold(ref.agentSessionId)).toBeNull();
  });
});
