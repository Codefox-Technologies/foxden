import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Plan 05 A4: the transcript route — call detail's scope, 404 when not yours or none, and every read access-logged. */
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));

const { env } = await import("@/lib/config/env");
const { db } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const { createSession } = await import("@/lib/auth/session");
const { resetDb } = await import("@/lib/test/db");
const { ensureProfileB } = await import("@/lib/engine/recording");
const route = await import("./route");
const { callDetail } = await import("@/lib/calls/query");

const base = env().BASE_URL;
const get = (id: string) => route.GET(new Request(`${base}/api/calls/${id}/transcript`), { params: Promise.resolve({ id }) });
const as = async (userId: string) => { auth.token = (await createSession(db, userId, {})).token; };
const LEAD = "usr_trleadxxxxxxxxxx", AGENT = "usr_tragentxxxxxxxxx", CALL = "int_trcallxxxxxxxxxx";

beforeEach(async () => {
  await resetDb();
  await ensureProfileB();
  await db.insert(schema.tenants).values({ id: "tnt_tr", name: "T" });
  await db.insert(schema.clients).values({ id: "cli_tr", tenantId: "tnt_tr", name: "T client" });
  await db.insert(schema.users).values([{ id: LEAD, email: "lead@cape.test", name: "Lee", role: "member", teamLead: true },
    { id: AGENT, email: "agent@cape.test", name: "Sam", role: "member" }]);
  await db.insert(schema.interactions).values({ id: CALL, tenantId: "tnt_tr", clientId: "cli_tr", direction: "inbound", state: "closed", closedAt: new Date() });
  await db.insert(schema.recordings).values({ id: "rec_trxxxxxxxxxxxxxx", interactionId: CALL, profileId: "twilio-b-customer-leg", mode: "auto", policyVersion: "t",
    noticeRequirement: "none", retentionClass: "t", state: "imported" });
  await db.insert(schema.recordingSegments).values({ id: "rsg_trxxxxxxxxxxxxxx", recordingId: "rec_trxxxxxxxxxxxxxx", profileId: "twilio-b-customer-leg", declaredChannels: 2,
    channelMap: { "1": "customer", "2": "agent" }, durationMs: 30_000, importState: "imported" });
  await db.insert(schema.transcripts).values({ id: "trn_trxxxxxxxxxxxxxx", segmentId: "rsg_trxxxxxxxxxxxxxx", interactionId: CALL, tenantId: "tnt_tr", clientId: "cli_tr",
    revision: 1, ownershipGeneration: 1, sttRoute: "gateway:transcribe", sttModel: "whisper-large-v3-turbo", audioSha256: "0".repeat(64),
    channels: [{ channel: 1, role: "customer", utterances: [{ startMs: 1000, endMs: 2000, text: "Hello there.", lang: "en", confidence: null }] },
      { channel: 2, role: "agent", utterances: [{ startMs: 3000, endMs: 4000, text: "Good morning.", lang: "en", confidence: null }] }] });
});

describe("GET /api/calls/:id/transcript (plan 05 A4)", () => {
  it("a lead reads it, and the read is access-logged call.transcript_view", async () => {
    await as(LEAD);
    const res = await get(CALL);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.transcript.lanes.map((l: { role: string; lines: { text: string }[] }) => [l.role, l.lines[0].text])).toEqual([["customer", "Hello there."], ["agent", "Good morning."]]);
    expect(body.analysis).toBeNull();
    const log = await db.select().from(schema.accessLog).where(eq(schema.accessLog.userId, LEAD));
    expect(log.map(l => [l.action, l.subject, l.detail])).toEqual([["call.transcript_view", `call:${CALL}`, { transcriptId: "trn_trxxxxxxxxxxxxxx" }]]);
  });

  it("an agent who did not take the call gets 404, and nothing is logged as read", async () => {
    await as(AGENT);
    expect((await get(CALL)).status).toBe(404);
    expect(await db.select().from(schema.accessLog)).toHaveLength(0);
    expect((await get("not-an-id")).status).toBe(400);
  });

  it("stage 5d I5: a manager is offered Release from review on a held recording, a lead is not", async () => {
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`UPDATE recording_segments SET import_state = 'quarantined'`);
    await db.insert(schema.users).values({ id: "usr_tradminxxxxxxxxx", email: "admin@cape.test", name: "Ada", role: "admin" });
    expect((await callDetail({ id: "usr_tradminxxxxxxxxx", role: "admin" }, CALL))).toMatchObject({ canReleaseRecording: true });
    expect((await callDetail({ id: LEAD, role: "member", teamLead: true }, CALL))?.canReleaseRecording).toBeUndefined();
    await db.execute(sql`UPDATE recording_segments SET import_state = 'imported'`);
    expect((await callDetail({ id: "usr_tradminxxxxxxxxx", role: "admin" }, CALL))?.canReleaseRecording).toBeUndefined();
  });
});
