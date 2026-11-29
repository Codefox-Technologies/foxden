import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, sql } from "@/lib/db/client";
import { accessLog } from "@/lib/db/schema/admin";
import { users } from "@/lib/db/schema/auth";
import { recordings, recordingSegments } from "@/lib/db/schema/recordings";
import { worklistItems } from "@/lib/db/schema/never-stranded";
import { clients, numbers } from "@/lib/db/schema/scope";
import { persistDelivery } from "@/lib/inbox/persist";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { account, address, callFixture, centreZone, e } from "@/lib/test/calls";
import { wrapUp } from "@/lib/engine/agent";
import { changeWorklistItem } from "@/lib/engine/worklist";
import { ensureProfileV } from "@/lib/engine/voicemail";
import { listOffers } from "@/lib/agent/session";
import { callerHistory } from "./caller-history";
import { callDetail } from "./query";

const requireApiUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/require-api-user", () => ({ requireApiUser }));
const { GET: offerCaller } = await import("@/app/api/agent/offers/[interactionId]/caller/route");
const { GET: pageCaller } = await import("@/app/api/calls/[id]/caller/route");

/**
 * Plan 02 P1/P2 — caller history. The acceptance shape of `02` §2.2: two
 * clients of one tenant share a customer's number, and each call's history is
 * its own client's only, whoever looks. Calls are driven through the real
 * engine paths (`lib/test/calls.ts`), so the caller numbers are the ones the
 * engine wrote and keyed.
 */
const CALLER = "+27820000001"; // callFixture's From
const OTHER_LINE = "+27100000002";
const verified = () => verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form");
let f: Awaited<ReturnType<typeof callFixture>>;
let seq = 0;
const sid = () => "CA" + String(++seq).padStart(32, "0");

/** A verified incoming request to any of our numbers from any `From`, with the caller then confirmed in the room: offerable. */
async function call(to = address, from: string = CALLER) {
  const callSid = sid();
  const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
    verification: verified(), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
    rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: callSid, To: to, From: from, Direction: "inbound" }).toString()) });
  const reply = await f.worker.plan(r.inboxId);
  if (reply.status !== "planned") throw new Error(`fixture refused: ${reply.status}`);
  await f.conferenceEvent({ FriendlyName: reply.plan.mediaSessionId, CallSid: callSid, ParticipantLabel: reply.plan.legId, StatusCallbackEvent: "participant-join" });
  return { ...reply, callSid, room: { FriendlyName: reply.plan.mediaSessionId }, id: reply.plan.interactionId };
}
/** The caller hangs up, and the room ends. */
async function hangUp(c: Awaited<ReturnType<typeof call>>) {
  await f.conferenceEvent({ ...c.room, CallSid: c.callSid, ParticipantLabel: c.plan.legId, StatusCallbackEvent: "participant-leave", ReasonParticipantLeft: "participant_hung_up" });
  await f.conferenceEvent({ ...c.room, StatusCallbackEvent: "conference-end" });
}
const viewer = (id: string, role: "admin" | "member" = "member") => ({ id, role, teamLead: false });
const req = (path: string) => new Request(`${e.BASE_URL}${path}`, { headers: { "user-agent": "vitest" } });
const historyRows = () => db.select().from(accessLog).where(eq(accessLog.action, "caller.history"));
const detailNote = async (id: string) => (await callDetail(viewer(ADMIN, "admin"), id))!.timeline.find(ev => ev.type === "wrapup.recorded")?.detail ?? null;

let jamie: Awaited<ReturnType<typeof f.agent>>, sam: Awaited<ReturnType<typeof f.agent>>, lee: Awaited<ReturnType<typeof f.agent>>;
let a1: Awaited<ReturnType<typeof call>>, missed: Awaited<ReturnType<typeof call>>, b1: Awaited<ReturnType<typeof call>>, anchor: Awaited<ReturnType<typeof call>>;
const ADMIN = "usr_adminxxxxxxxxxxx";

beforeEach(async () => {
  f = await callFixture();
  await centreZone(f.tenantId); // the centre's clock is Johannesburg's (0080: no calendar would read in UTC)
  await db.insert(clients).values({ id: "cli_other", tenantId: f.tenantId, name: "Other client" });
  await db.insert(numbers).values({ id: "num_other", e164: OTHER_LINE, tenantId: f.tenantId, clientId: "cli_other", label: "Other line" });
  await db.insert(users).values({ id: ADMIN, email: "admin@cape.test", name: "Ada Admin", role: "admin" });
  jamie = await f.agent("jamie@cape.test", "Jamie");
  sam = await f.agent("sam@cape.test", "Sam");
  lee = await f.agent("lee@cape.test", "Lee");
  // Client A: answered by Jamie and wrapped up; then a call the caller gave up on, which Sam claims from the worklist.
  a1 = await call();
  await f.answer(a1, jamie, sid());
  expect(await wrapUp(f.worker.engine, { ...jamie, interactionId: a1.id, outcome: "follow_up", note: "will email invoice" })).toEqual({ status: "recorded" });
  await hangUp(a1);
  missed = await call();
  await hangUp(missed);
  const [item] = await db.select().from(worklistItems).where(eq(worklistItems.interactionId, missed.id));
  expect(await changeWorklistItem(f.worker.engine, { userId: sam.userId, itemId: item.id, action: "claim" })).toMatchObject({ status: "ok" });
  // Client B: the same customer, the other client's line.
  b1 = await call(OTHER_LINE);
  await hangUp(b1);
  // Client A again: the call now ringing.
  anchor = await call();
  requireApiUser.mockReset();
});

describe("plan 02 P1: caller history is the anchor call's client's, never another's (§2.2)", () => {
  it("two clients, same number: each anchor sees only its own client's contacts, and never itself; the note is kept beside the log and still shown (PD-2)", async () => {
    const a = await callerHistory(viewer(sam.userId), anchor.id);
    expect(a).toMatchObject({ lookup: "ok", incomplete: false, number: { display: "+27 82 000 0001", class: "presented" },
      anchor: { interactionId: anchor.id, clientLabel: "Calls client" }, totals: { contacts: 2, answered: 1, missed: 1, voicemails: 0, openWork: 1 } });
    expect(a!.recent.map(r => r.interactionId)).toEqual([missed.id, a1.id]);
    // D4: an agent sees a colleague's call — when, which line, who, the outcome and the note.
    expect(a!.recent[1]).toMatchObject({ contact: "answered", lineLabel: "Calls", agentNames: ["Jamie"], outcome: "follow_up", note: "will email invoice", viewable: false });
    expect(a!.recent[0]).toMatchObject({ contact: "missed", outcome: "abandoned", agentNames: [], note: null });
    expect(a!.openWork).toEqual([expect.objectContaining({ kind: "missed", reason: "abandoned", state: "claimed", claimedBy: "Sam" })]);

    const b = await callerHistory(viewer(ADMIN, "admin"), b1.id);
    expect(b).toMatchObject({ lookup: "ok", anchor: { clientLabel: "Other client" }, totals: { contacts: 0, answered: 0, missed: 0 }, recent: [], openWork: [] });
    const bPage = await callerHistory(viewer(ADMIN, "admin"), b1.id, { includeAnchor: true, limit: 200 });
    expect(bPage!.recent.map(r => r.interactionId)).toEqual([b1.id]);
    expect(bPage!.recent[0]).toMatchObject({ lineLabel: "Other line", contact: "missed" });
    expect(bPage!.openWork).toEqual([expect.objectContaining({ kind: "missed", reason: "abandoned", state: "open", claimedBy: null })]);
    expect(bPage!.totals.openWork).toBe(1);
    // …and client A's page, opened from the first call, lists all three of A's and none of B's.
    const aPage = await callerHistory(viewer(ADMIN, "admin"), a1.id, { includeAnchor: true, limit: 200 });
    expect(aPage!.recent.map(r => r.interactionId)).toEqual([anchor.id, missed.id, a1.id]);
    expect(aPage!.recent[0]).toMatchObject({ contact: "live", outcome: null });
    expect(aPage!.totals).toMatchObject({ contacts: 3, answered: 1, missed: 1 });

    // Stage 11 P0c (PD-2): a saved note is not in `wrapup.recorded`, which says only that there is one; caller history and
    // call detail still show it.
    const [ev] = await sql<{ payload: Record<string, unknown> }[]>`SELECT payload FROM call_events WHERE interaction_id = ${a1.id} AND type = 'wrapup.recorded'`;
    expect(ev.payload).not.toHaveProperty("note");
    expect(ev.payload).toMatchObject({ hasNote: true });
    expect(JSON.stringify(ev.payload)).not.toContain("will email invoice");
    expect((await callerHistory(viewer(ADMIN, "admin"), anchor.id))!.recent.find(r => r.interactionId === a1.id)).toMatchObject({ note: "will email invoice" });
    expect(await detailNote(a1.id)).toContain("“will email invoice”");
  });

  it("a withheld number has no history and says so; so does one the worker has not keyed yet — never \"first call\"", async () => {
    const hidden = await call(address, "anonymous");
    expect(await callerHistory(viewer(ADMIN, "admin"), hidden.id)).toMatchObject({ lookup: "withheld", number: { display: null, class: "withheld" }, recent: [] });
    await sql`UPDATE caller_numbers SET number_key = NULL WHERE interaction_id = ${anchor.id}`;
    expect(await callerHistory(viewer(ADMIN, "admin"), anchor.id)).toMatchObject({ lookup: "not-indexed", number: { display: "+27 82 000 0001" }, recent: [] });
  });

  it("an earlier call still waiting for its key leaves the history marked incomplete (0025)", async () => {
    await sql`UPDATE caller_numbers SET number_key = NULL WHERE interaction_id = ${a1.id}`;
    const h = await callerHistory(viewer(ADMIN, "admin"), anchor.id);
    expect(h).toMatchObject({ lookup: "ok", incomplete: true });
    expect(h!.recent.map(r => r.interactionId)).toEqual([missed.id]);
    // Another client's unkeyed rows say nothing about this one.
    await sql`UPDATE caller_numbers SET number_key = (SELECT number_key FROM caller_numbers WHERE interaction_id = ${anchor.id}) WHERE interaction_id = ${a1.id}`;
    await sql`UPDATE caller_numbers SET number_key = NULL WHERE interaction_id = ${b1.id}`;
    expect(await callerHistory(viewer(ADMIN, "admin"), anchor.id)).toMatchObject({ incomplete: false });
  });

  it("a recording is playable only where recordingFile would serve it: the agent on the call, a lead or manager — not a colleague", async () => {
    await db.transaction(tx => ensureProfileV(tx));
    await db.insert(recordings).values({ id: "rec_historyxxxxxxxx", interactionId: a1.id, profileId: "twilio-v-voicemail", mode: "auto", policyVersion: "t",
      noticeRequirement: "t", retentionClass: "t", legalHold: "no", state: "imported" });
    await db.insert(recordingSegments).values({ id: "rsg_historyxxxxxxxx", recordingId: "rec_historyxxxxxxxx", profileId: "twilio-v-voicemail", declaredChannels: 2,
      channelMap: { "1": "customer", "2": "mix" }, importState: "imported", storageKey: "recordings/x.wav", sha256: "ab".repeat(32) });
    const row = async (id: string, role: "admin" | "member" = "member") => (await callerHistory(viewer(id, role), anchor.id))!.recent.find(r => r.interactionId === a1.id);
    expect(await row(jamie.userId)).toMatchObject({ viewable: true, recording: { segmentId: "rsg_historyxxxxxxxx", importState: "imported", playable: true } });
    expect(await row(ADMIN, "admin")).toMatchObject({ viewable: true, recording: { playable: true } });
    expect(await row(sam.userId)).toMatchObject({ viewable: false, note: "will email invoice", recording: { segmentId: null, importState: "imported", playable: false } });
  });

  it("open work lists the oldest ten and counts them all (the spike's own number had 130 waiting)", async () => {
    const [item] = await db.select().from(worklistItems).where(eq(worklistItems.interactionId, missed.id));
    // Eleven more calls from the number that nobody answered, each with its open item, as the engine leaves them (the
    // seed's own `missed` is one, driven): the rule here is the read's order, limit and count.
    await sql`INSERT INTO interactions (id, tenant_id, client_id, direction, state, number_id, started_at, closed_at)
      SELECT 'int_openwork' || lpad(g::text, 8, '0'), ${f.tenantId}, 'cli_calls', 'inbound', 'closed', 'num_calls', now(), now() FROM generate_series(1, 11) g`;
    await sql`INSERT INTO caller_numbers (interaction_id, tenant_id, client_id, started_at, number_class, e164, number_key)
      SELECT 'int_openwork' || lpad(g::text, 8, '0'), cn.tenant_id, cn.client_id, now(), cn.number_class, cn.e164, cn.number_key
      FROM caller_numbers cn, generate_series(1, 11) g WHERE cn.interaction_id = ${anchor.id}`;
    await sql`INSERT INTO worklist_items (id, tenant_id, client_id, interaction_id, number_id, kind, reason)
      SELECT 'wli_openwork' || lpad(g::text, 8, '0'), ${f.tenantId}, 'cli_calls', 'int_openwork' || lpad(g::text, 8, '0'), 'num_calls', 'missed', 'abandoned'
      FROM generate_series(1, 11) g`;
    const h = await callerHistory(viewer(ADMIN, "admin"), anchor.id);
    expect(h!.totals.openWork).toBe(12);
    expect(h!.openWork).toHaveLength(10);
    expect(h!.openWork[0].itemId).toBe(item.id);
  });

  it("listOffers carries the caller's number as people read it, and none for a withheld caller", async () => {
    const hidden = await call(address, "private");
    const offers = await listOffers(f.tenantId, sam.userId);
    expect(offers).toEqual(expect.arrayContaining([expect.objectContaining({ interactionId: anchor.id, callerNumber: "+27 82 000 0001" }),
      expect.objectContaining({ interactionId: hidden.id, callerNumber: null })]));
  });
});

describe("stage 11 P0c (PD-2): the wrap-up note lives beside the log, not in it", () => {
  // A saved note: the first test above. Retention clearing it (and every copy): recording/copy-retention.int.
  it("a wrap-up without a note says so, and stores nothing", async () => {
    const c = await call();
    await f.answer(c, sam, sid());
    expect(await wrapUp(f.worker.engine, { ...sam, interactionId: c.id, outcome: "resolved", note: null })).toEqual({ status: "recorded" });
    const [ev] = await sql<{ payload: Record<string, unknown> }[]>`SELECT payload FROM call_events WHERE interaction_id = ${c.id} AND type = 'wrapup.recorded'`;
    expect(ev.payload).toMatchObject({ hasNote: false });
    expect(await sql`SELECT 1 FROM wrapup_notes WHERE interaction_id = ${c.id}`).toHaveLength(0);
  });
});

describe("plan 02 P1: GET /api/agent/offers/[id]/caller", () => {
  const get = (who: { userId: string; agentSessionId: string; generation: number }, id: string, role: "member" | "admin" = "member") => {
    requireApiUser.mockResolvedValueOnce({ id: who.userId, role, teamLead: false });
    return offerCaller(req(`/api/agent/offers/${id}/caller?agentSessionId=${who.agentSessionId}&generation=${who.generation}`), { params: Promise.resolve({ interactionId: id }) });
  };

  it("serves the offered call's last contacts, uncached, with one access-log row; a console no longer current is told so, unlogged", async () => {
    // A console that is no longer current is told so, as on every console route, and nothing is logged.
    expect((await get({ ...sam, generation: sam.generation + 1 }, anchor.id)).status).toBe(409);
    expect(await historyRows()).toEqual([]);
    const res = await get(sam, anchor.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.recent.map((r: { interactionId: string }) => r.interactionId)).toEqual([missed.id, a1.id]);
    expect(await historyRows()).toEqual([expect.objectContaining({ userId: sam.userId, subject: `call:${anchor.id}`, detail: { surface: "offer" }, userAgent: "vitest" })]);
    // The offer's tape (stage 2b console): every contact of the last 90 days by kind, newest first, and the centre's zone for "Tue 14:02 SAST".
    expect(body.tape).toEqual([{ at: body.recent[0].startedAt, contact: "missed" }, { at: body.recent[1].startedAt, contact: "answered" }]);
    expect(body.zone).toBe("Africa/Johannesburg");
  });

  it("the tape holds the last 90 days only; the totals still count every contact", async () => {
    await sql`UPDATE caller_numbers SET started_at = now() - interval '100 days' WHERE interaction_id = ${a1.id}`;
    const h = await callerHistory(viewer(sam.userId), anchor.id, { tapeDays: 90 });
    expect(h!.tape!.map(t => t.contact)).toEqual(["missed"]);
    expect(h!.totals.contacts).toBe(2);
    // Without the option (the caller page) there is no tape.
    expect((await callerHistory(viewer(sam.userId), anchor.id))!.tape).toBeUndefined();
  });

  it("404s alike for a call no longer offered to you, one of another's, and one that does not exist — and logs none of them", async () => {
    await f.answer(anchor, lee, sid());
    expect((await get(lee, anchor.id)).status).toBe(200); // on the call: allowed
    for (const id of [anchor.id, b1.id, "int_nosuchcallxxxxxx"]) {
      const res = await get(sam, id);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ code: "not_found" });
    }
    expect((await historyRows()).map(r => r.userId)).toEqual([lee.userId]);
  });
});

describe("plan 02 P2: GET /api/calls/[id]/caller", () => {
  const get = (userId: string, id: string, role: "member" | "admin" = "member") => {
    requireApiUser.mockResolvedValueOnce({ id: userId, role, teamLead: false });
    return pageCaller(req(`/api/calls/${id}/caller`), { params: Promise.resolve({ id }) });
  };

  it("follows call detail — a manager any call, an agent a call they were on — plus worklist calls; 404 otherwise, unlogged", async () => {
    const admin = await get(ADMIN, missed.id, "admin");
    expect(admin.status).toBe(200);
    expect(admin.headers.get("cache-control")).toBe("no-store");
    expect((await admin.json()).recent).toHaveLength(3);
    const own = await get(jamie.userId, a1.id);
    expect(own.status).toBe(200);
    // Jamie's page shows Sam's claim and the missed call too (D4), but only Jamie's own call opens.
    expect((await own.json()).recent.map((r: { interactionId: string; viewable: boolean }) => [r.interactionId, r.viewable]))
      .toEqual([[anchor.id, false], [missed.id, false], [a1.id, true]]);
    expect((await get(sam.userId, a1.id)).status).toBe(404);
    // A worklist call is every member's to return (03 §1.7): the worklist's "Caller history" opens for an agent who never took it.
    const fromWorklist = await get(lee.userId, missed.id);
    expect(fromWorklist.status).toBe(200);
    expect((await fromWorklist.json()).recent.map((r: { viewable: boolean }) => r.viewable)).toEqual([false, false, false]);
    expect((await get(ADMIN, "int_nosuchcallxxxxxx", "admin")).status).toBe(404);
    expect((await get(ADMIN, "not-an-id", "admin")).status).toBe(400);
    expect((await historyRows()).map(r => [r.userId, r.subject, r.detail])).toEqual([
      [ADMIN, `call:${missed.id}`, { surface: "page" }], [jamie.userId, `call:${a1.id}`, { surface: "page" }], [lee.userId, `call:${missed.id}`, { surface: "page" }]]);
  });
});

describe("plan 02 P2: the calls list carries the caller", () => {
  it("formats a presented number and names the class of the others", async () => {
    const { listCalls } = await import("./query");
    const hidden = await call(address, "anonymous");
    const rows = await listCalls(viewer(ADMIN, "admin"), 50);
    expect(rows.find(r => r.interactionId === a1.id)).toMatchObject({ callerNumber: "+27 82 000 0001", callerClass: "presented" });
    expect(rows.find(r => r.interactionId === hidden.id)).toMatchObject({ callerNumber: null, callerClass: "withheld" });
    expect(await db.select().from(worklistItems).where(and(eq(worklistItems.interactionId, missed.id), eq(worklistItems.state, "claimed")))).toHaveLength(1);
  });
});
