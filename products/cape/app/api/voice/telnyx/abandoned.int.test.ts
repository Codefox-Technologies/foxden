import { after } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { callEvents, interactions } from "@/lib/db/schema/engine";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { startFakeTelnyx, type FakeTelnyx } from "@/lib/test/fake-telnyx";
import { telnyxRequest } from "@/lib/test/telnyx";
import { callCompleted, callCompletedByCaller, conferenceEvent, inboundInstruction, TX } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { decisionService } from "@/lib/worker/service";
import { planInboundCall } from "@/lib/voice/inbound";
import { configureVoicemail, sweepQueueVisits } from "@/lib/engine/voicemail";
import { correlateInbox } from "@/lib/engine/observe";
import { dispatchRedirects } from "@/lib/executor/cleanup";
import { telnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import { listWorklist } from "@/lib/worklist/query";
import * as incoming from "./incoming/route";
import * as callStatusRoute from "./call-status/route";
import * as conferenceStatus from "./conference-status/route";

/**
 * Reproduce-first (12:10 UTC, cape_dev inbox 467–473): a caller queued
 * on a staffed Telnyx line hung up after ~25 s and was recorded
 * `unserved-unknown` with nothing on the worklist. On Twilio the same caller is
 * `abandoned` with a `missed/abandoned` item, from `ReasonParticipantLeft=
 * participant_hung_up`. Telnyx's `participant-leave` carries no reason (G3);
 * what says the caller hung up is the call-status `HangupSource=caller`.
 */
const saved = vi.hoisted(() => {
  const keep = { CAPE_VOICE_DRIVER: process.env.CAPE_VOICE_DRIVER, TELNYX_ACCOUNT_SID: process.env.TELNYX_ACCOUNT_SID };
  process.env.CAPE_VOICE_DRIVER = "telnyx";
  process.env.TELNYX_ACCOUNT_SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; // = TX.account
  return keep;
});
vi.mock("@/lib/voice/inbound", () => ({ planInboundCall: vi.fn(), planAgentJoin: vi.fn(), reportInboundDelivery: vi.fn() }));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));

const e = env();
let fake: FakeTelnyx;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; gate: ExecutorGate };

beforeAll(async () => { fake = await startFakeTelnyx(); });
afterAll(async () => {
  await fake.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); fake.reset();
  const engine = await acquireEngineLease(testIdentity());
  const executor = await acquireExecutorLease(testIdentity(), engine, async () => false);
  const gate = new ExecutorGate(executor);
  worker = { engine, gate };
  const plan = decisionService(engine, executor, { baseUrl: e.BASE_URL, accountSid: TX.account, planSecret: e.APP_SECRET });
  vi.mocked(planInboundCall).mockImplementation(ctx => gate.run(() => plan(ctx.inboxId)));
  vi.mocked(after).mockImplementation(() => {});
  configureVoicemail(e.BASE_URL);
  await db.insert(tenants).values({ id: "tnt_tx", name: "Codefox" });
  await db.insert(clients).values({ id: "cli_tx", tenantId: "tnt_tx", name: "Codefox" });
  await db.insert(numbers).values({ id: "num_tx", e164: TX.number, tenantId: "tnt_tx", clientId: "cli_tx", label: "Telnyx line", driver: "telnyx" });
  await db.insert(calendars).values({ id: "cal_tx", tenantId: "tnt_tx", name: "Codefox", timeZone: "Africa/Johannesburg",
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
  const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS d`;
  await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_tx", date: today.d, kind: "open", reason: "test" });
});

/** A staffed Telnyx line: the caller is answered into the conference, and Telnyx confirms them in the room. */
async function waitingCaller() {
  await staffTenant("tnt_tx");
  const res = await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()));
  expect(res.status).toBe(200);
  const doc = await res.text();
  const mediaSessionId = /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)![1];
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)![1];
  await conference("participant-join", { FriendlyName: mediaSessionId, ParticipantLabel: legId, SequenceNumber: "2" });
  return { mediaSessionId, legId };
}
async function conference(event: string, over: Record<string, string>) {
  expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status", conferenceEvent(event, over)))).status).toBe(204);
  await correlateInbox(worker.engine);
}
/** The room's end as the real call delivered it: the caller's leave (sequence 3) and the conference's end (4), no reason on either. */
async function roomEnds(call: { mediaSessionId: string; legId: string }) {
  await conference("participant-leave", { FriendlyName: call.mediaSessionId, ParticipantLabel: call.legId, SequenceNumber: "3" });
  await conference("conference-end", { FriendlyName: call.mediaSessionId, ParticipantLabel: call.legId, SequenceNumber: "4" });
}
async function callStatus(form: Record<string, string>) {
  expect((await callStatusRoute.POST(telnyxRequest("/api/voice/telnyx/call-status", form))).status).toBe(204);
  await correlateInbox(worker.engine);
}
const outcome = async () => (await db.select().from(interactions))[0].outcome;
const worklist = async () => (await listWorklist("tnt_tx", "open")).items;
const events = async (type: string) => (await db.select().from(callEvents).orderBy(callEvents.logPosition)).filter(r => r.type === type);

describe("a queued Telnyx caller who hangs up is abandoned, as on Twilio", () => {
  /** Plan 02 P0: the abandoned wait runs to when the caller's hang-up reached us, bounded; and (review 2a I2) the visit left
   * then, in the room-first order too, where it had first left `unknown`. */
  async function waitBounded() {
    const [v] = await db.select().from(queueVisits);
    const [ended] = await sql<{ received_at: Date }[]>`SELECT received_at FROM observations WHERE type = 'leg.ended'`;
    expect(v).toMatchObject({ exitReason: "abandoned", waitCompleteness: "bounded", waitMs: new Date(ended.received_at).getTime() - v.enteredAt.getTime() });
    expect(v.exitedAt!.getTime()).toBe(new Date(ended.received_at).getTime());
    expect(v.waitMs).toBeGreaterThanOrEqual(9_000);
  }

  it("in the real order (call-status first, then the room): abandoned, a missed/abandoned item, the visit left abandoned, its wait bounded; the call-status fact carries who hung up", async () => {
    const call = await waitingCaller();
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '9 seconds'`;
    await callStatus(callCompletedByCaller());
    // The call-status fact carries who hung up on the customer's leg.ended.
    expect((await events("leg.ended"))[0].payload).toMatchObject({ callStatus: "completed", endedBy: "caller" });
    expect(await outcome()).toBe("abandoned");
    await roomEnds(call);
    expect(await outcome()).toBe("abandoned");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "missed", reason: "abandoned", voicemail: null })]);
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "abandoned", next: "disconnect" });
    expect((await events("interaction.outcome_recorded"))[0].payload).toMatchObject({ outcome: "abandoned", endCause: "customer-disconnect",
      phase: "queue", evidence: expect.objectContaining({ customerHungUp: true }) });
    await waitBounded();
  });

  it("in the other order (the room ends first) the late call-status amends the outcome to abandoned, its wait bounded", async () => {
    const call = await waitingCaller();
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '9 seconds'`;
    await roomEnds(call);
    // The room ended with no reason (G3): nothing yet says who ended it.
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ exitReason: "unknown", waitMs: null, waitCompleteness: "unknown" });
    await callStatus(callCompletedByCaller());
    expect(await outcome()).toBe("abandoned");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "missed", reason: "abandoned" })]);
    // Review E1 C1: the visit, and the log, agree with the amended outcome.
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "abandoned", next: "disconnect" });
    expect((await events("queue.left_amended")).map(e => e.payload)).toEqual([expect.objectContaining({ from: "unknown", exitReason: "abandoned", phase: "queue",
      waitCompleteness: "bounded" })]);
    await waitBounded();
  });

  it("plan 02 P0: nobody logged in, the caller hangs up on the message — still `rejected` (a refusal), not abandoned", async () => {
    const res = await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()));
    expect(res.status).toBe(200);
    await callStatus(callCompletedByCaller());
    expect(await outcome()).toBe("rejected");
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "rejected-empty", next: "voicemail", waitMs: 0 });
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "missed", reason: "no-agents" })]);
  });

  it("a call Cape ended (HangupSource=callee) is no evidence of a hang-up: still unserved-unknown", async () => {
    const call = await waitingCaller();
    await callStatus(callCompleted());
    await roomEnds(call);
    expect(await outcome()).toBe("unserved-unknown");
    expect(await worklist()).toEqual([]);
  });

  it("with no HangupSource at all: still unserved-unknown", async () => {
    const call = await waitingCaller();
    const form = callCompletedByCaller();
    delete form.HangupSource;
    await callStatus(form);
    await roomEnds(call);
    expect(await outcome()).toBe("unserved-unknown");
    expect(await worklist()).toEqual([]);
  });

  it("a caller Cape redirected to voicemail at max wait who hangs up before leaving a message is timed-out, not abandoned", async () => {
    const call = await waitingCaller();
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '1 hour'`;
    await sweepQueueVisits(worker.engine);
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "timed-out", next: "voicemail" });
    fake.on("POST", /^\/v2\/texml\/Accounts\/[^/]+\/Calls\/[^/]+$/, () => ({ json: { sid: TX.call } }));
    await dispatchRedirects(worker.engine, worker.gate, telnyxMutations(telnyxApi({ apiKey: "cape-integration-test-telnyx-key", base: fake.url }), TX.account, e.BASE_URL).redirect);
    // Our redirect takes the caller out of the room; then they hang up on the greeting.
    await roomEnds(call);
    await callStatus(callCompletedByCaller());
    expect(await outcome()).toBe("timed-out");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "missed", reason: "timed-out" })]);
    expect(await events("interaction.outcome_amended")).toEqual([]);
  });
});
