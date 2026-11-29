import { getExpectedTwilioSignature } from "twilio";
import { NextRequest } from "next/server";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { commands } from "@/lib/db/schema/executor";
import { interactions, legs } from "@/lib/db/schema/engine";
import { adapterBindings, adapterConnections, observationInbox, observations, rawPayloads } from "@/lib/db/schema/observations";
import { clients, tenants } from "@/lib/db/schema/scope";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { telnyxRequest } from "@/lib/test/telnyx";
import { paramsToObject } from "@/lib/driver/twilio/signature";
import { callCompleted, conferenceEvent, inboundInstruction, recordingStatus, TX } from "@/lib/test/telnyx-fixtures";
import * as incoming from "./incoming/route";
import * as callStatus from "./call-status/route";
import * as conferenceStatus from "./conference-status/route";
import * as recordingStatusRoute from "./recording-status/route";
import * as twilioCallStatus from "@/app/api/voice/twilio/call-status/route";
import { normalizePendingCallStatusReceipts } from "@/lib/driver/twilio/call-observation";
import { newId } from "@/lib/ids";
import { correlateInbox } from "@/lib/engine/observe";
import { workerFixture } from "@/lib/test/worker";
import { verifyTelnyxWebhook } from "@/lib/driver/telnyx/verify";
import { verifyWebhook as verifyTwilioWebhook } from "@/lib/driver/twilio/webhook";

/**
 * Slice 1: a signed Telnyx delivery goes route → inbox → observation with the
 * driver taken from the route; a delivery that fails verification is kept as
 * a refused receipt (so TX-E4 can diagnose it) and becomes nothing else.
 * Instruction and call-status bodies are captured (TX-E4); conference and recording bodies are from docs, unconfirmed.
 */
const ROUTES = { "call-status": callStatus, "conference-status": conferenceStatus, "recording-status": recordingStatusRoute, incoming } as const;
const post = (name: keyof typeof ROUTES, req: NextRequest) => ROUTES[name].POST(req);
const at = (name: keyof typeof ROUTES) => `/api/voice/telnyx/${name}`;

async function receipts() {
  return db.select({ inbox: observationInbox, raw: rawPayloads, connection: adapterConnections }).from(observationInbox)
    .innerJoin(rawPayloads, eq(rawPayloads.id, observationInbox.rawPayloadRef))
    .innerJoin(adapterConnections, eq(adapterConnections.id, observationInbox.adapterConnectionId)).orderBy(observationInbox.id);
}

beforeEach(async () => { await resetDb(); resetWebhookConnection(); });

describe("Telnyx intake: signed deliveries", () => {
  it("call status: verified, persisted as telnyx, normalized to leg.ended — unattributed while nothing is bound under telnyx", async () => {
    const res = await post("call-status", telnyxRequest(at("call-status"), callCompleted()));
    expect(res.status).toBe(204);
    const [row] = await receipts();
    expect(row.connection.driver).toBe("telnyx");
    expect(row.raw.driver).toBe("telnyx");
    expect(row.inbox.signatureVerified).toBe("yes");
    expect(row.raw.body?.verification).toMatchObject({ result: { valid: true }, validator: "cape-ed25519/v1", mode: "ed25519-timestamp-body" });
    // The signing headers are kept, so the bytes can be re-verified later.
    expect(row.raw.headers).toHaveProperty("telnyx-signature-ed25519");
    expect(row.inbox.stableKey).toMatch(/^\d+:telnyx\.call-status\|/);
    const [obs] = await db.select().from(observations).where(eq(observations.inboxId, row.inbox.id));
    expect(obs).toMatchObject({ type: "leg.ended", ownershipState: "unattributed", sequenceInScope: 0, timingQuality: "provider-asserted", interactionId: null,
      providerTime: new Date("2026-09-30T06:05:50.496Z") });
    expect(row.inbox.state).toBe("quarantined");
    const bindings = await db.select().from(adapterBindings);
    expect(bindings.map(b => [b.driver, b.ourKind, b.providerScope, b.providerId])).toEqual([["telnyx", "sequence_scope", TX.account, TX.call]]);
  });

  it("call status: attributed to a leg bound under telnyx exactly as Twilio's would be (the same neutral fact)", async () => {
    await db.insert(tenants).values({ id: "tnt_tx", name: "T" });
    await db.insert(clients).values({ id: "cli_tx", tenantId: "tnt_tx", name: "C" });
    await db.insert(interactions).values({ id: "int_tx", tenantId: "tnt_tx", clientId: "cli_tx", direction: "inbound", routingGeneration: 1 });
    await db.insert(legs).values({ id: "leg_tx", interactionId: "int_tx", tenantId: "tnt_tx", role: "customer", state: "answered" });
    await db.insert(adapterBindings).values({ id: "bnd_tx", driver: "telnyx", ourId: "leg_tx", ourKind: "leg", providerScope: TX.account, providerId: TX.call });
    expect((await post("call-status", telnyxRequest(at("call-status"), callCompleted()))).status).toBe(204);
    const [obs] = await db.select().from(observations);
    expect(obs).toMatchObject({ type: "leg.ended", ownershipState: "attributed", tenantId: "tnt_tx", interactionId: "int_tx", legId: "leg_tx",
      payload: { callStatus: "completed" } });
  });

  it("call status: a delivery for another TeXML app on the same account is not ours, even when its call is bound", async () => {
    await db.insert(adapterBindings).values({ id: "bnd_tx", driver: "telnyx", ourId: "leg_tx", ourKind: "leg", providerScope: TX.account, providerId: TX.call });
    expect((await post("call-status", telnyxRequest(at("call-status"), callCompleted({ ConnectionId: "5555" })))).status).toBe(204);
    const [obs] = await db.select().from(observations);
    expect(obs.ownershipState).toBe("unattributed");
  });

  it("call status: a redelivery of the same occurrence collapses onto the first", async () => {
    await post("call-status", telnyxRequest(at("call-status"), callCompleted()));
    await post("call-status", telnyxRequest(at("call-status"), callCompleted()));
    expect((await db.select().from(observations)).length).toBe(1);
  });

  it("call status: a progress status is kept as evidence and becomes no fact", async () => {
    await post("call-status", telnyxRequest(at("call-status"), callCompleted({ CallStatus: "in-progress" })));
    const [row] = await receipts();
    expect(row.inbox.state).toBe("refused");
    expect(await db.select().from(observations)).toEqual([]);
  });

  it.each([["participant-join", "member.joined"], ["participant-leave", "member.left"], ["conference-start", "session.started"], ["conference-end", "session.ended"]])(
    "conference %s → %s, unattributed and quarantined, bound only as a sequence scope", async (event, type) => {
      expect((await post("conference-status", telnyxRequest(at("conference-status"), conferenceEvent(event)))).status).toBe(204);
      const [row] = await receipts();
      expect(row.connection.driver).toBe("telnyx");
      const [obs] = await db.select().from(observations).where(eq(observations.inboxId, row.inbox.id));
      expect(obs).toMatchObject({ type, ownershipState: "unattributed", legId: null, sequenceInScope: 2 });
      expect(row.inbox.state).toBe("quarantined");
      expect(row.raw.body?.disposition).toEqual({ state: "quarantined", reason: "unattributed_conference_callback" });
    });

  it("conference: the docs' placeholder ConferenceSid is not an id, so the delivery is kept and quarantined as malformed", async () => {
    await post("conference-status", telnyxRequest(at("conference-status"), conferenceEvent("participant-join", { ConferenceSid: "conf_abc123def456" })));
    const [row] = await receipts();
    expect(row.raw.body?.disposition).toEqual({ state: "quarantined", reason: "malformed_conference_callback" });
    expect(await db.select().from(observations)).toEqual([]);
  });

  it("recording status: verified and kept pending with its occurrence key; the Twilio instance's engine does not read it", async () => {
    expect((await post("recording-status", telnyxRequest(at("recording-status"), recordingStatus("completed")))).status).toBe(204);
    const [row] = await receipts();
    expect(row).toMatchObject({ inbox: { state: "pending", signatureVerified: "yes" }, raw: { driver: "telnyx" } });
    expect(row.inbox.stableKey).toMatch(/^\d+:telnyx\.recording-status\|/);
  });

  it("incoming: the instruction fetch verifies and is kept, then refused with a 503 that says why — no worker, no plan", async () => {
    const res = await post("incoming", telnyxRequest(at("incoming"), inboundInstruction()));
    expect(res.status).toBe(503);
    expect(await res.text()).toBe("telnyx driver not enabled");
    const [row] = await receipts();
    expect(row).toMatchObject({ inbox: { state: "refused", signatureVerified: "yes", eventType: "instruction-request:incoming" }, raw: { driver: "telnyx" } });
    expect(row.raw.body?.disposition).toEqual({ state: "refused", reason: "telnyx_driver_not_enabled" });
    expect(await db.select().from(commands)).toEqual([]);
  });
});

describe("Telnyx intake: refused before anything but the refused receipt is written", () => {
  // One signature and one timestamp: every reason refuses through the same receipt, and each is
  // `lib/driver/telnyx/verify.test.ts`'s (unsigned, another key, a tampered body, stale, future, a duplicated header).
  const cases: Array<[string, () => Parameters<typeof telnyxRequest>[2], string]> = [
    ["signed over a different body", () => ({ signedBody: new URLSearchParams(callCompleted({ CallStatus: "busy" })).toString() }), "bad_signature"],
    ["a malformed timestamp", () => ({ timestamp: "soon" }), "malformed_timestamp"],
  ];
  it.each(cases)("%s: 403 on every route; one refused receipt naming the reason; no observation, binding or key", async (_, opts, reason) => {
    for (const name of Object.keys(ROUTES) as Array<keyof typeof ROUTES>) {
      const body = name === "conference-status" ? conferenceEvent("participant-join") : name === "recording-status" ? recordingStatus("completed")
        : name === "incoming" ? inboundInstruction() : callCompleted();
      const res = await post(name, telnyxRequest(at(name), body, opts()));
      expect(res.status).toBe(403);
      expect(await res.text()).toBe("invalid signature");
    }
    const rows = await receipts();
    expect(rows.length).toBe(4);
    for (const row of rows) {
      expect(row.inbox).toMatchObject({ state: "refused", signatureVerified: "no" });
      expect(row.inbox.stableKey).toMatch(/^no-occurrence\|/);
      expect(row.raw.body?.verification).toMatchObject({ result: { valid: false, reason } });
      expect(row.connection.driver).toBe("telnyx");
    }
    expect(await db.select().from(observations)).toEqual([]);
    expect(await db.select().from(adapterBindings)).toEqual([]);
  });

  it("the two drivers do not accept each other's signatures", async () => {
    // A Twilio-signed request on the Telnyx route…
    const params = new URLSearchParams(callCompleted());
    const twilioSig = getExpectedTwilioSignature(process.env.TWILIO_AUTH_TOKEN!, `${process.env.BASE_URL}${at("call-status")}`, paramsToObject(params));
    const asTwilio = new NextRequest(`${process.env.BASE_URL}${at("call-status")}`, { method: "POST", body: params.toString(),
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": twilioSig } });
    expect((await post("call-status", asTwilio)).status).toBe(403);
    // …and a Telnyx-signed one on the Twilio route.
    expect((await twilioCallStatus.POST(telnyxRequest("/api/voice/twilio/call-status", callCompleted()))).status).toBe(403);
    const rows = await receipts();
    expect(rows.map(r => [r.raw.driver, r.inbox.signatureVerified])).toEqual([["telnyx", "no"], ["twilio", "no"]]);
  });
});

describe("DV B1: the unbound-origination grace is the instance driver's alone", () => {
  /** One of our (Twilio, the instance driver's) external originations, submitted and not yet bound — as the review's scratch scenario. */
  async function originationInFlight(mediaSessionId = newId("med")) {
    const tenantId = newId("tnt"), clientId = newId("cli"), interactionId = newId("int"), operationId = newId("opr"), commandId = newId("cmd");
    await db.execute(sql`INSERT INTO tenants (id, name) VALUES (${tenantId}, 'T')`);
    await db.execute(sql`INSERT INTO clients (id, tenant_id, name) VALUES (${clientId}, ${tenantId}, 'C')`);
    await db.execute(sql`INSERT INTO interactions (id, tenant_id, client_id, direction) VALUES (${interactionId}, ${tenantId}, ${clientId}, 'inbound')`);
    const [{ seq }] = await db.execute<{ seq: string }>(sql`INSERT INTO decisions (id, leader_epoch) VALUES (${newId("cmd")}, 1) RETURNING seq`);
    const legId = newId("leg");
    await db.execute(sql`INSERT INTO operations (id, tenant_id, client_id, interaction_id, kind, effect_observation, effect_deadline)
      VALUES (${operationId}, ${tenantId}, ${clientId}, ${interactionId}, 'originate-external-leg', 'member.joined', now() + interval '30 seconds')`);
    await db.execute(sql`INSERT INTO commands (id, operation_id, tenant_id, client_id, interaction_id, resource_id, affected_resources,
        resource_expectations, fence_class, leader_epoch, decision_seq, decision_ordinal, policy_ref, deadline, desired_effect, effect_class, conflict_class, state)
      VALUES (${commandId}, ${operationId}, ${tenantId}, ${clientId}, ${interactionId}, ${legId}, ARRAY[${legId}]::text[],
        ${JSON.stringify([{ resourceId: legId, kind: "leg", revisionAtCommit: 1, barrierSeq: 0 }])}::jsonb, 'strict-revision', 1, ${String(seq)}, 0,
        ${newId("pol")}, now() + interval '30 seconds', ${JSON.stringify({ kind: "participant.originate", legId, mediaSessionId })}::jsonb,
        'generative-chargeable', 'ordinary', 'submitted')`);
    await db.execute(sql`INSERT INTO command_submissions (id, command_id, executor_epoch, request_fingerprint) VALUES (${newId("sub")}, ${commandId}, 1, 'abc')`);
    return { mediaSessionId };
  }
  const age = () => db.execute(sql`UPDATE observation_inbox SET received_at = received_at - interval '10 minutes'`);

  it("a Telnyx call status is not held pending behind a Twilio origination: quarantined, not stranded (no Telnyx sweep exists)", async () => {
    await originationInFlight();
    expect((await post("call-status", telnyxRequest(at("call-status"), callCompleted()))).status).toBe(204);
    await age();
    await normalizePendingCallStatusReceipts(process.env.TWILIO_ACCOUNT_SID!); // the only sweep there is — Twilio's
    const [row] = await receipts();
    expect(row.inbox.state).toBe("quarantined");
    expect(row.raw.body?.disposition).toEqual({ state: "quarantined", reason: "unattributed_call_status_callback" });
    const [obs] = await db.select().from(observations).where(eq(observations.inboxId, row.inbox.id));
    expect(obs).toMatchObject({ type: "leg.ended", ownershipState: "unattributed" });
  });

  it("a Telnyx conference callback naming a room with a Twilio origination in flight is not held pending either", async () => {
    const { mediaSessionId } = await originationInFlight();
    expect((await post("conference-status", telnyxRequest(at("conference-status"), conferenceEvent("participant-join", { FriendlyName: mediaSessionId, ParticipantLabel: "" })))).status).toBe(204);
    const [row] = await receipts();
    expect(row.inbox.state).toBe("quarantined");
    expect(row.raw.body?.disposition).toEqual({ state: "quarantined", reason: "unattributed_conference_callback" });
  });

  it("Twilio unchanged: an unbound Twilio call status still waits out the grace while its origination is in flight", async () => {
    await originationInFlight();
    const url = `${process.env.BASE_URL}/api/voice/twilio/call-status`;
    const params = new URLSearchParams({ AccountSid: process.env.TWILIO_ACCOUNT_SID!, CallSid: "CA" + "9".repeat(32), CallStatus: "ringing", SequenceNumber: "0" });
    const signature = getExpectedTwilioSignature(process.env.TWILIO_AUTH_TOKEN!, url, paramsToObject(params));
    expect((await twilioCallStatus.POST(new NextRequest(url, { method: "POST", body: params.toString(),
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": signature } }))).status).toBe(204);
    const [row] = await receipts();
    expect(row.inbox.state).toBe("pending");
    expect(await db.select().from(observations)).toEqual([]);
  });
});

describe("DV C4: VerifiedDelivery.scope means the binding providerScope on every driver, or null", () => {
  it("Telnyx: no configured account id, so null — never the TeXML app id, which no binding is made under", async () => {
    const v = await verifyTelnyxWebhook(telnyxRequest(at("call-status"), callCompleted()));
    expect(v?.result.valid).toBe(true);
    expect(v?.scope).toBeNull();
    // What the intake binds under is the delivery's AccountSid, not the app id.
    await post("call-status", telnyxRequest(at("call-status"), callCompleted()));
    expect((await db.select().from(adapterBindings)).map(b => b.providerScope)).toEqual([TX.account]);
  });

  it("Twilio unchanged: the configured account SID, which is the binding providerScope", async () => {
    const url = `${process.env.BASE_URL}/api/voice/twilio/call-status`;
    const v = await verifyTwilioWebhook(new NextRequest(url, { method: "POST", body: "", headers: { "content-type": "application/x-www-form-urlencoded" } }));
    expect(v?.scope).toBe(process.env.TWILIO_ACCOUNT_SID);
  });
});

describe("DV C5: the engine correlates only the instance driver's observations", () => {
  it("a pending, attributed Telnyx observation is not applied on a Twilio instance", async () => {
    await db.insert(tenants).values({ id: "tnt_tx", name: "T" });
    await db.insert(clients).values({ id: "cli_tx", tenantId: "tnt_tx", name: "C" });
    await db.insert(interactions).values({ id: "int_tx", tenantId: "tnt_tx", clientId: "cli_tx", direction: "inbound", routingGeneration: 1 });
    await db.insert(legs).values({ id: "leg_tx", interactionId: "int_tx", tenantId: "tnt_tx", role: "customer", state: "answered" });
    await db.insert(adapterBindings).values({ id: "bnd_tx", driver: "telnyx", ourId: "leg_tx", ourKind: "leg", providerScope: TX.account, providerId: TX.call });
    expect((await post("call-status", telnyxRequest(at("call-status"), callCompleted()))).status).toBe(204);
    const [before] = await receipts();
    expect(before.inbox.state).toBe("pending");
    const worker = await workerFixture();
    await correlateInbox(worker.engine);
    const [after] = await receipts();
    expect(after.inbox.state).toBe("pending");
    const [obs] = await db.select().from(observations);
    expect(obs).toMatchObject({ ownershipState: "attributed", legId: "leg_tx", appliedAt: null });
    expect((await db.select().from(legs).where(eq(legs.id, "leg_tx")))[0].state).toBe("answered");
  });
});
