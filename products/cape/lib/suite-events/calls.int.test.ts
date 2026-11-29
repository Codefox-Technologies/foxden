import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * H14: Cape tells the suite a customer call ended (`cape.call.ended`) and that its recording went (`cape.call.deleted`),
 * once each, in the very decision that records it; the engine's pass pushes them to Admin, signed; and Vulpes Library
 * reads a call's notes through its own door, signed, logged, and never the transcript or the number.
 */
const { FEED, PAIR } = vi.hoisted(() => {
  const FEED = "cape-feed-secret-for-the-suite-events-0123456789";
  const PAIR = "library-cape-pair-secret-0123456789abcdef";
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.test.invalid";
  process.env.CODEFOX_AUTH_FEED_SECRET = FEED;
  process.env.LIBRARY_CAPE_SECRET = PAIR;
  return { FEED, PAIR };
});

const { sql, db } = await import("@/lib/db/client");
const { validateSuiteEvent } = await import("@codefox/shared/contracts/suite-events.ts");
const { SIGNATURE_HEADER, signedBodyPayload, verifySignature } = await import("@codefox/shared/contracts/hmac.ts");
const { TIMESTAMP_HEADER } = await import("@codefox/shared/contracts/feed-client.ts");
const { capeCallAnswerSchema, signLibraryToCape } = await import("@codefox/shared/contracts/library-cape.ts");
const { callFixture } = await import("@/lib/test/calls");
const { hangUp, wrapUp } = await import("@/lib/engine/agent");
const { decide } = await import("@/lib/engine/decide");
const { dispatchCleanup } = await import("@/lib/executor/cleanup");
const { ensureProfileV } = await import("@/lib/engine/voicemail");
const { capeOrigin, putLink } = await import("@/lib/fennec/settings");
const { recordings, recordingSegments } = await import("@/lib/db/schema/recordings");
const { callDeletedEventId, callEndedEventId } = await import("./calls");
const { flushSuiteEvents } = await import("./producer");
const { POST } = await import("@/app/api/suite/library/calls/route");

const CUSTOMER = "CA" + "1".repeat(32), A_LEG = "CA" + "9".repeat(32);
const ORG = "org_codefox_ai";
let f: Awaited<ReturnType<typeof callFixture>>;
let ADMIN: string;

const outbox = () => sql<{ id: string; event: Record<string, unknown> & { type: string; subject: Record<string, string>; data: Record<string, unknown>; orgId: string | null };
  posted_at: Date | null }[]>`SELECT id, event, posted_at FROM suite_event_outbox ORDER BY created_at, id`;
const scopeOf = (id: string) => ({ tenantId: f.tenantId, clientId: "cli_calls", interactionId: id });

/** An inbound call Ann answers and both leave: closed, handled, no wrap-up yet. */
async function answeredCall() {
  const ann = await f.agent("ann@example.com", "Ann");
  const c = await f.customerCall(CUSTOMER);
  const joined = await f.answer(c, ann, A_LEG);
  const id = c.plan.interactionId;
  await hangUp(f.worker.engine, { userId: ann.userId, agentSessionId: ann.agentSessionId, generation: ann.generation, interactionId: id });
  await dispatchCleanup(f.worker.engine, f.worker.gate, async () => {});
  await f.conferenceEvent({ ...c.room, CallSid: A_LEG, ParticipantLabel: joined.plan.legId, StatusCallbackEvent: "participant-leave" });
  await f.conferenceEvent({ ...c.room, CallSid: c.callSid, ParticipantLabel: c.plan.legId, StatusCallbackEvent: "participant-leave" });
  await f.callStatus(c.callSid, "completed");
  await f.conferenceEvent({ ...c.room, StatusCallbackEvent: "conference-end" });
  const [row] = await sql`SELECT state FROM interactions WHERE id = ${id}`;
  if (row.state !== "closed") throw new Error("fixture: call not closed");
  return { id, ref: { userId: ann.userId, agentSessionId: ann.agentSessionId, generation: ann.generation, interactionId: id } };
}

/** A caller who hung up before anyone answered. */
async function missedCall(customer = "CA" + "2".repeat(32)) {
  const c = await f.customerCall(customer);
  await f.conferenceEvent({ ...c.room, CallSid: c.callSid, ParticipantLabel: c.plan.legId, StatusCallbackEvent: "participant-leave" });
  await f.callStatus(c.callSid, "completed");
  await f.conferenceEvent({ ...c.room, StatusCallbackEvent: "conference-end" });
  return c.plan.interactionId;
}

/** A kept recording of the call with a transcript and Cape's summary of it. */
async function summarised(id: string) {
  await db.transaction(tx => ensureProfileV(tx));
  await db.insert(recordings).values({ id: "rec_suitexxxxxxxxxxx", interactionId: id, profileId: "twilio-v-voicemail", mode: "auto", policyVersion: "t",
    noticeRequirement: "t", retentionClass: "t", legalHold: "no", state: "imported" });
  await db.insert(recordingSegments).values({ id: "rsg_suitexxxxxxxxxxx", recordingId: "rec_suitexxxxxxxxxxx", profileId: "twilio-v-voicemail",
    declaredChannels: 2, channelMap: { "1": "customer", "2": "mix" }, importState: "imported", storageKey: "recordings/suite.wav", sha256: "ab".repeat(32) });
  await sql`INSERT INTO call_ai (segment_id, interaction_id, tenant_id, client_id, state) VALUES ('rsg_suitexxxxxxxxxxx', ${id}, ${f.tenantId}, 'cli_calls', 'ready')`;
  await sql`INSERT INTO transcripts (id, segment_id, interaction_id, tenant_id, client_id, revision, ownership_generation, stt_route, stt_model, channels, audio_sha256)
    VALUES ('trn_suitexxxxxxxxxxx', 'rsg_suitexxxxxxxxxxx', ${id}, ${f.tenantId}, 'cli_calls', 1, 1, 'groq-whisper-large-v3-turbo', 'whisper',
      ${JSON.stringify([{ channel: 1, role: "customer", utterances: [{ startMs: 0, endMs: 900, text: "My card number is four four four.", lang: "en", confidence: null }] }])}::jsonb, ${"ab".repeat(32)})`;
  await sql`INSERT INTO call_analyses (id, segment_id, interaction_id, tenant_id, client_id, transcript_id, transcript_revision, ownership_generation, llm_route, model,
      prompt_version, outcome_set, summary, follow_up)
    VALUES ('ana_suitexxxxxxxxxxx', 'rsg_suitexxxxxxxxxxx', ${id}, ${f.tenantId}, 'cli_calls', 'trn_suitexxxxxxxxxxx', 1, 1, 'gateway', 'm', 'summary-v1',
      'provisional-m1', ${JSON.stringify(["They asked about the renewal.", "We agreed to send a quote."])}::jsonb, 'Send the quote by Friday.')`;
}

/** One read through Library's door, signed as Library signs it. */
async function read(body: Record<string, unknown>, secret = PAIR) {
  const raw = JSON.stringify(body);
  const res = await POST(new Request("https://calls.test.invalid/api/suite/library/calls", { method: "POST", body: raw, headers: signLibraryToCape(raw, secret) }));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
const libraryLog = () => sql<{ action: string; subject: string; detail: { outcome: string } }[]>`SELECT action, subject, detail FROM access_log WHERE app = 'library' ORDER BY id`;

beforeEach(async () => {
  f = await callFixture();
  ADMIN = await f.user("admin@example.com", "Admin");
  // The client's Fennec link names its organisation, as Settings → Fennec does (its default is this instance's own).
  await db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_calls", enabled: true, orgId: ORG, userId: ADMIN }));
});
afterEach(() => vi.restoreAllMocks());

describe("cape.call.ended", () => {
  it("is written once, in the decision that closes a customer call, with ids and facts only", async () => {
    const id = await missedCall();
    const rows = await outbox();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(callEndedEventId(id));
    expect(validateSuiteEvent(rows[0]!.event).ok).toBe(true);
    expect(rows[0]!.event).toMatchObject({ type: "cape.call.ended", product: "cape", orgId: ORG, subject: { callId: id },
      data: { direction: "inbound", fennecContactId: null, transcript: false, notes: false } });
    expect(rows[0]!.event.data.durationSec).toBeGreaterThanOrEqual(0);
    // The event and the close are one decision: the log's close is there, and the event names the same start.
    const [closed] = await sql`SELECT decision_seq FROM call_events WHERE interaction_id = ${id} AND type = 'interaction.closed'`;
    expect(closed).toBeTruthy();
    const [call] = await sql<{ started_at: Date }[]>`SELECT started_at FROM interactions WHERE id = ${id}`;
    expect(rows[0]!.event.data.startedAt).toBe(new Date(call!.started_at).toISOString());
    // Never the caller's number, anywhere in what goes out.
    const [cn] = await sql<{ e164: string }[]>`SELECT e164 FROM caller_numbers WHERE interaction_id = ${id}`;
    expect(cn!.e164).toMatch(/^\+\d+$/);
    expect(JSON.stringify(rows[0]!.event)).not.toContain(cn!.e164.slice(1));
    // A close recorded again (a replayed decision) writes no second event.
    await decide(f.worker.engine, d => d.event("interaction.closed", { reason: "customer_leg_ended" }, scopeOf(id)));
    expect(await outbox()).toHaveLength(1);
  });

  it("rolls back with the decision that would have closed the call", async () => {
    const id = await missedCall();
    await sql`DELETE FROM suite_event_outbox`;
    await expect(decide(f.worker.engine, async d => {
      await d.event("interaction.closed", { reason: "customer_leg_ended" }, scopeOf(id));
      throw new Error("the decision fails");
    })).rejects.toThrow("the decision fails");
    expect(await outbox()).toEqual([]);
    await decide(f.worker.engine, d => d.event("interaction.closed", { reason: "customer_leg_ended" }, scopeOf(id)));
    expect((await outbox()).map(r => r.event.type)).toEqual(["cape.call.ended"]);
  });

  it("names the other party as Cape holds them: the number's one Fennec match, never a guess between two", async () => {
    const id = await missedCall();
    const [cn] = await sql<{ e164: string }[]>`SELECT e164 FROM caller_numbers WHERE interaction_id = ${id}`;
    const match = (contactId: string) => ({ contactId, name: "Ana", company: "Northwind", url: `https://crm.test.invalid/contacts/${contactId}`, ownerEmail: null, doNotCall: false });
    const ended = async () => {
      await sql`DELETE FROM suite_event_outbox`;
      await decide(f.worker.engine, d => d.event("interaction.closed", { reason: "customer_leg_ended" }, scopeOf(id)));
      return (await outbox())[0]!.event.data.fennecContactId;
    };
    await sql`INSERT INTO contact_matches (tenant_id, client_id, e164, matches) VALUES (${f.tenantId}, 'cli_calls', ${cn!.e164}, ${JSON.stringify([match("cnt_ana")])}::jsonb)`;
    expect(await ended()).toBe("cnt_ana");
    await sql`UPDATE contact_matches SET matches = ${JSON.stringify([match("cnt_ana"), match("cnt_ben")])}::jsonb`;
    expect(await ended()).toBeNull();
  });

  it("follows the client's Fennec switch for new calls only: none while it is off, nor for a call before it went on, nor with no link", async () => {
    const { defaultOrgId } = await import("@/lib/fennec/settings");
    const endedAgain = async (id: string) => {
      await sql`DELETE FROM suite_event_outbox`;
      await decide(f.worker.engine, d => d.event("interaction.closed", { reason: "customer_leg_ended" }, scopeOf(id)));
      return outbox();
    };
    const setLink = (enabled: boolean) => db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_calls", enabled, orgId: ORG, userId: ADMIN }));
    // Switched off before the call: no event, and the door has no such call for anyone.
    await setLink(false);
    const off = await missedCall();
    expect(await outbox()).toEqual([]);
    expect((await read({ type: "library.call.read", orgId: ORG, callId: off })).json).toEqual({ found: false });
    // Switched on again after the call closed: the call is still not the link's, as no Fennec delivery would carry it.
    await setLink(true);
    expect(await endedAgain(off)).toEqual([]);
    expect((await read({ type: "library.call.read", orgId: ORG, callId: off })).json).toEqual({ found: false });
    // A call that closes while it is on is told, and read, as before.
    const on = await missedCall("CA" + "3".repeat(32));
    expect((await outbox()).map(r => [r.event.type, r.event.orgId])).toEqual([["cape.call.ended", ORG]]);
    expect((await read({ type: "library.call.read", orgId: ORG, callId: on })).json).toMatchObject({ found: true, call: { id: on } });
    // No link at all: a call that closes then is never told, and is never served to whichever organisation asks.
    await sql`DELETE FROM fennec_links`;
    const unlinked = await missedCall("CA" + "5".repeat(32));
    expect(await endedAgain(unlinked)).toEqual([]);
    for (const orgId of [ORG, defaultOrgId(), "org_someone_else"]) expect((await read({ type: "library.call.read", orgId, callId: unlinked })).json).toEqual({ found: false });
  });

  it("keeps serving a call it already told the suite of, whatever the link does after: off, off and on again, or gone", async () => {
    const setLink = (enabled: boolean) => db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_calls", enabled, orgId: ORG, userId: ADMIN }));
    const told = await missedCall();
    expect((await outbox()).map(r => [r.event.type, r.event.orgId])).toEqual([["cape.call.ended", ORG]]);
    const served = async (orgId = ORG) => (await read({ type: "library.call.read", orgId, callId: told })).json;
    // Switched off: no new call leaves, and the one already told stays readable by the organisation it was told under.
    await setLink(false);
    expect(await served()).toMatchObject({ found: true, call: { id: told } });
    expect(await served("org_someone_else")).toEqual({ found: false });
    // Off and on again (which starts the link anew): still served.
    await setLink(true);
    expect(await served()).toMatchObject({ found: true, call: { id: told } });
    // Its deletion is told under the same organisation, whatever the link says now.
    await sql`DELETE FROM fennec_links`;
    expect(await served()).toMatchObject({ found: true, call: { id: told } });
    await sql`DELETE FROM suite_event_outbox`;
    await decide(f.worker.engine, d => d.event("recording.deleted", { recordingId: "rec_x", segmentId: "rsg_x", reason: "retention" }, scopeOf(told)));
    expect((await outbox()).map(r => [r.event.type, r.event.orgId])).toEqual([["cape.call.deleted", ORG]]);
  });

  it("takes back what was told under an organisation the link no longer names; switching it off and on with the same one keeps it", async () => {
    const { saveLink } = await import("@/lib/fennec/admin");
    const { env } = await import("@/lib/config/env");
    // Switching a link on needs this box's half of the Fennec pair.
    const paired = { ...env(), FENNEC_ORIGIN: "https://crm.test.invalid", CAPE_FENNEC_SECRET: "cape-fennec-pair-secret-0123456789abcdef" };
    const save = (enabled: boolean, orgId: string) =>
      saveLink({ userId: ADMIN, req: new Request("https://calls.test.invalid/api/admin/fennec/cli_calls") }, f.tenantId, "cli_calls", { enabled, orgId }, paired);
    // Told under the organisation the link was saved with (the prefilled one, say).
    const told = await missedCall();
    await sql`DELETE FROM suite_event_outbox`;
    // Off and on again with the same organisation: what was told stays told, and nothing is taken back.
    expect(await save(false, ORG)).toBe("ok");
    expect(await save(true, ORG)).toBe("ok");
    expect(await outbox()).toEqual([]);
    expect((await read({ type: "library.call.read", orgId: ORG, callId: told })).json).toMatchObject({ found: true });
    // The admin corrects the organisation: the call told under the old one is told deleted under it, and no
    // organisation reads it any more.
    expect(await save(true, "org_corrected")).toBe("ok");
    expect((await outbox()).map(r => [r.id, r.event.type, r.event.orgId, r.event.data])).toEqual([[callDeletedEventId(told), "cape.call.deleted", ORG, { reason: "erasure" }]]);
    for (const orgId of [ORG, "org_corrected"]) expect((await read({ type: "library.call.read", orgId, callId: told })).json).toEqual({ found: false });
    // A call that closes now is told under the corrected organisation, and read under it.
    const fresh = await missedCall("CA" + "7".repeat(32));
    expect((await read({ type: "library.call.read", orgId: "org_corrected", callId: fresh })).json).toMatchObject({ found: true });
  });

  it("is never written, and the call never read by Library, while its number is on the never-send-to-AI list", async () => {
    const id = await missedCall();
    expect((await read({ type: "library.call.read", orgId: ORG, callId: id })).json).toMatchObject({ found: true });
    const [cn] = await sql<{ e164: string }[]>`SELECT e164 FROM caller_numbers WHERE interaction_id = ${id}`;
    // A call of another number, told too, is not touched.
    const other = await missedCall("CA" + "6".repeat(32));
    await sql`UPDATE caller_numbers SET e164 = '+27829990001' WHERE interaction_id = ${other}`;
    await sql`DELETE FROM suite_event_outbox`;
    // An admin adds the number: the call the suite was told of is told deleted at once, as an erasure (the caller's
    // objection), under the organisation it was told under, so Library lets it go now rather than at its next read.
    const { addNeverSend } = await import("@/lib/ai/policy");
    expect(await addNeverSend({ userId: ADMIN, req: new Request("https://calls.test.invalid/api/admin/ai/never-send") }, f.tenantId, { e164: cn!.e164 }, "ZA")).toMatchObject({ status: "ok" });
    expect((await outbox()).map(r => [r.id, r.event.type, r.event.orgId, r.event.data])).toEqual([[callDeletedEventId(id), "cape.call.deleted", ORG, { reason: "erasure" }]]);
    await sql`DELETE FROM suite_event_outbox`;
    await decide(f.worker.engine, d => d.event("interaction.closed", { reason: "customer_leg_ended" }, scopeOf(id)));
    expect(await outbox()).toEqual([]);
    expect((await read({ type: "library.call.read", orgId: ORG, callId: id })).json).toEqual({ found: false });
    // Its deletion is still told: it only ever takes a copy away.
    await decide(f.worker.engine, d => d.event("recording.deleted", { recordingId: "rec_x", segmentId: "rsg_x", reason: "retention" }, scopeOf(id)));
    expect((await outbox()).map(r => r.event.type)).toEqual(["cape.call.deleted"]);
  });

  it("is never written for an internal call, nor while Cape has no Codefox Admin", async () => {
    const id = await missedCall();
    await sql`DELETE FROM suite_event_outbox`;
    // The other party is one of this instance's own lines.
    await sql`UPDATE caller_numbers SET e164 = '+27100000001', number_class = 'presented' WHERE interaction_id = ${id}`;
    await decide(f.worker.engine, d => d.event("interaction.closed", { reason: "customer_leg_ended" }, scopeOf(id)));
    expect(await outbox()).toEqual([]);
    const { suiteEventsConfig } = await import("./emit");
    expect(suiteEventsConfig({ CODEFOX_AUTH_ORIGIN: undefined, CODEFOX_AUTH_FEED_SECRET: undefined } as never)).toBeNull();
  });
});

describe("cape.call.deleted", () => {
  it("is written once per call when retention deletes its recording, whatever number of recordings go", async () => {
    const id = await missedCall();
    await sql`DELETE FROM suite_event_outbox`;
    for (const segmentId of ["rsg_onexxxxxxxxxxxxx", "rsg_twoxxxxxxxxxxxxx"]) {
      await decide(f.worker.engine, d => d.event("recording.deleted", { recordingId: "rec_x", segmentId, reason: "retention" }, scopeOf(id)));
    }
    const rows = await outbox();
    expect(rows.map(r => [r.id, r.event.type, r.event.data])).toEqual([[callDeletedEventId(id), "cape.call.deleted", { reason: "retention" }]]);
  });

  it("is written once when retention clears a customer call's wrap-up note, and never for a call that does not leave Cape", async () => {
    const { sweepNoteRetention } = await import("@/lib/recording/retention");
    const c = await answeredCall();
    expect(await wrapUp(f.worker.engine, { ...c.ref, outcome: "resolved", note: "Wants a quote by Friday." })).toEqual({ status: "recorded" });
    // An internal call with a note of its own, past retention too.
    const internal = await missedCall("CA" + "4".repeat(32));
    await sql`UPDATE caller_numbers SET e164 = '+27100000001', number_class = 'presented' WHERE interaction_id = ${internal}`;
    const [evt] = await sql<{ id: string }[]>`SELECT id FROM call_events WHERE interaction_id = ${c.id} AND type = 'wrapup.recorded'`;
    await sql`INSERT INTO call_events (id, tenant_id, client_id, interaction_id, type, payload, leader_epoch, recorded_at)
      VALUES ('evt_internalnote', ${f.tenantId}, 'cli_calls', ${internal}, 'wrapup.recorded', '{"hasNote": true}', ${f.worker.engine.leaderEpoch}, now())`;
    await sql`INSERT INTO wrapup_notes (event_id, interaction_id, tenant_id, note) VALUES ('evt_internalnote', ${internal}, ${f.tenantId}, 'An internal note.')`;
    // A year on: both calls and their notes are past the default retention.
    await sql`UPDATE interactions SET started_at = started_at - interval '400 days', closed_at = closed_at - interval '400 days' WHERE id IN (${c.id}, ${internal})`;
    await sql`UPDATE wrapup_notes SET created_at = created_at - interval '400 days' WHERE interaction_id IN (${c.id}, ${internal})`;
    // The client's Fennec link was on before then (it is the switch that lets a call leave Cape at all).
    await sql`UPDATE fennec_links SET enabled_at = enabled_at - interval '401 days'`;
    await sql`DELETE FROM suite_event_outbox`;
    expect(await sweepNoteRetention()).toMatchObject({ deleted: 2 });
    expect(await sql`SELECT note FROM wrapup_notes WHERE event_id = ${evt!.id}`).toEqual([{ note: null }]);
    // Library's copy of the note goes with Cape's, by the deletion it already takes, under the one id per call.
    expect((await outbox()).map(r => [r.id, r.event.type, r.event.orgId, r.event.subject, r.event.data])).toEqual([[callDeletedEventId(c.id), "cape.call.deleted", ORG, { callId: c.id }, { reason: "retention" }]]);
    // A recording of the same call deleted later adds nothing: the deletion was told once.
    await decide(f.worker.engine, d => d.event("recording.deleted", { recordingId: "rec_x", segmentId: "rsg_x", reason: "retention" }, scopeOf(c.id)));
    expect(await outbox()).toHaveLength(1);
  });
});

describe("the push to Admin", () => {
  it("posts the outbox to Admin's /api/events, signed with Cape's feed secret, and marks it posted", async () => {
    await missedCall();
    const seen: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: String(init.body), headers: init.headers as Record<string, string> });
      return Response.json({ accepted: 1 });
    }) as unknown as typeof fetch;
    expect(await flushSuiteEvents({ fetchImpl })).toEqual({ posted: 1 });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://admin.test.invalid/api/events");
    const ts = seen[0]!.headers[TIMESTAMP_HEADER]!;
    expect(verifySignature(signedBodyPayload(ts, seen[0]!.body), FEED, seen[0]!.headers[SIGNATURE_HEADER])).toBe(true);
    expect((JSON.parse(seen[0]!.body) as { events: Array<{ type: string }> }).events.map(e => e.type)).toEqual(["cape.call.ended"]);
    expect((await outbox())[0]!.posted_at).not.toBeNull();
    expect(await flushSuiteEvents({ fetchImpl })).toEqual({ posted: 0 });
    expect(seen).toHaveLength(1);
  });
});

describe("Library's read of a call (POST /api/suite/library/calls)", () => {
  it("answers what a call page is made of, settled once wrapped up, and never the transcript or the number", async () => {
    const c = await answeredCall();
    await summarised(c.id);
    // Ended, not wrapped up, not an hour past: Cape says more is coming.
    const early = await read({ type: "library.call.read", orgId: ORG, callId: c.id });
    expect(early.status).toBe(200);
    expect(early.json).toMatchObject({ found: true, call: { id: c.id, settled: false } });
    expect(await wrapUp(f.worker.engine, { ...c.ref, outcome: "resolved", note: "Wants a quote by Friday." })).toEqual({ status: "recorded" });
    const got = await read({ type: "library.call.read", orgId: ORG, callId: c.id });
    expect(capeCallAnswerSchema.parse(got.json)).toEqual({ found: true, call: expect.objectContaining({ id: c.id, direction: "inbound", fennecContactId: null,
      path: `/calls/${c.id}`, outcome: "Resolved", note: "Wants a quote by Friday.",
      summary: ["They asked about the renewal.", "We agreed to send a quote."], followUp: "Send the quote by Friday.", settled: true }) });
    const text = JSON.stringify(got.json);
    expect(text).not.toContain("four four four");
    // Never an address: Library draws the link on the Cape it reached, whatever this box's console address is.
    expect(text).not.toContain(capeOrigin());
    expect(text).not.toContain("://");
    const [cn] = await sql<{ e164: string }[]>`SELECT e164 FROM caller_numbers WHERE interaction_id = ${c.id}`;
    expect(text).not.toContain(cn!.e164.slice(1));
    // Each read is in the access log as Library's.
    expect((await libraryLog()).map(r => [r.action, r.subject, r.detail.outcome])).toEqual([["library.call", `call:${c.id}`, "served"], ["library.call", `call:${c.id}`, "served"]]);
  });

  it("is not settled while AI work restarted on it is running, however long ago the call closed, and is once that work is stale", async () => {
    const c = await answeredCall();
    await summarised(c.id);
    await wrapUp(f.worker.engine, { ...c.ref, outcome: "resolved", note: "Wants a quote by Friday." });
    // Seven hours on, an admin presses Retry: the call's AI work starts again now.
    await sql`UPDATE interactions SET started_at = started_at - interval '7 hours', closed_at = closed_at - interval '7 hours' WHERE id = ${c.id}`;
    await sql`INSERT INTO job_outbox (id, kind, payload) VALUES ('job_suitexxxxxxxxxxx', 'ai.transcribe', '{}')`;
    await sql`UPDATE call_ai SET state = 'queued', job_id = 'job_suitexxxxxxxxxxx', updated_at = now() WHERE interaction_id = ${c.id}`;
    expect((await read({ type: "library.call.read", orgId: ORG, callId: c.id })).json).toMatchObject({ found: true, call: { settled: false } });
    // Work that has not moved for the wait no longer holds the call back.
    await sql`UPDATE call_ai SET updated_at = now() - interval '7 hours' WHERE interaction_id = ${c.id}`;
    expect((await read({ type: "library.call.read", orgId: ORG, callId: c.id })).json).toMatchObject({ found: true, call: { settled: true } });
  });

  it("a summary retention took is not read, though the agent's note still is", async () => {
    const c = await answeredCall();
    await summarised(c.id);
    await wrapUp(f.worker.engine, { ...c.ref, outcome: "resolved", note: "Wants a quote by Friday." });
    await sql`UPDATE transcripts SET channels = NULL, deleted_at = now(), deleted_reason = 'retention'`;
    await sql`UPDATE call_analyses SET summary = NULL, follow_up = NULL, deleted_at = now(), deleted_reason = 'retention'`;
    expect((await read({ type: "library.call.read", orgId: ORG, callId: c.id })).json).toMatchObject({ found: true,
      call: { summary: [], followUp: null, note: "Wants a quote by Friday." } });
  });

  it("is not found alike for another organisation, an internal call and no such call, and refuses a bad signature", async () => {
    const id = await missedCall();
    expect((await read({ type: "library.call.read", orgId: "org_someone_else", callId: id })).json).toEqual({ found: false });
    expect((await read({ type: "library.call.read", orgId: ORG, callId: "int_nosuchcallxxxxxx" })).json).toEqual({ found: false });
    await sql`UPDATE caller_numbers SET e164 = '+27100000001', number_class = 'presented' WHERE interaction_id = ${id}`;
    expect((await read({ type: "library.call.read", orgId: ORG, callId: id })).json).toEqual({ found: false });
    const forged = await read({ type: "library.call.read", orgId: ORG, callId: id }, `${PAIR}-not-it`);
    expect(forged).toEqual({ status: 401, json: { error: "bad_signature" } });
    expect((await read({ type: "library.call.read", orgId: ORG, callId: id, transcript: true })).status).toBe(400);
    // An unsigned or badly signed request is refused and writes nothing to the access log (its rate limit stays): only a
    // read the pair's secret signed is Library's to log.
    const unsigned = await POST(new Request("https://calls.test.invalid/api/suite/library/calls", { method: "POST", body: JSON.stringify({ type: "library.call.read", orgId: ORG, callId: id }) }));
    expect(unsigned.status).toBe(401);
    expect((await libraryLog()).map(r => r.detail.outcome)).toEqual(["not_found", "not_found", "not_found"]);
  });
});
