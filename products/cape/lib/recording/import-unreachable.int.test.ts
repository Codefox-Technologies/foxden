import { beforeEach, expect, it } from "vitest";

const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const { driverConfig } = await import("@/lib/driver/config");
const { callFixture } = await import("@/lib/test/calls");
const { ensureProfileV } = await import("@/lib/engine/voicemail");
const { importCompletedSegments } = await import("./import");

let f: Awaited<ReturnType<typeof callFixture>>;
beforeEach(async () => {
  f = await callFixture();
  await db.transaction(tx => ensureProfileV(tx));
});

async function segment(n: number) {
  const tail = `unreach${String(n).padStart(11, "0")}`, interactionId = `int_${tail}`, recordingId = `rec_${tail}`, id = `rsg_${tail}`;
  await db.insert(schema.interactions).values({ id: interactionId, tenantId: f.tenantId, clientId: "cli_calls", direction: "inbound", state: "closed", closedAt: new Date() });
  await db.insert(schema.recordings).values({ id: recordingId, interactionId, profileId: "twilio-v-voicemail", mode: "auto", policyVersion: "t",
    noticeRequirement: "t", retentionClass: "t", legalHold: "no", state: "stopped" });
  await db.insert(schema.recordingSegments).values({ id, recordingId, profileId: "twilio-v-voicemail", declaredChannels: 1, channelMap: { "1": "customer" }, importState: "pending" });
  await db.insert(schema.adapterBindings).values({ id: `bnd_${tail}`, driver: driverConfig().id, ourKind: "recording_segment", ourId: id, providerScope: "acct", providerId: id });
  return id;
}
const state = async (id: string) => (await sql<{ import_state: string }[]>`SELECT import_state FROM recording_segments WHERE id = ${id}`)[0].import_state;
const alerts = async () => (await sql<{ faults: string[] }[]>`SELECT payload->'faults' AS faults FROM call_events WHERE type = 'alert.raised' AND payload->>'kind' = 'recording_import_failed'`).map(r => r.faults);
const pass = (downloadRecording: (r: { id: string }) => Promise<never>, over = {}) =>
  importCompletedSegments(f.worker.engine, { storageDir: env().STORAGE_DIR, downloadRecording: downloadRecording as never, ...over });

it("waits its turn, so five that cannot be reached do not hold up the sixth", async () => {
  const ids = [];
  for (let n = 1; n <= 6; n++) ids.push(await segment(n));
  const asked: string[] = [];
  const down = async ({ id }: { id: string }): Promise<never> => { asked.push(id); throw new Error("fetch failed"); };
  await pass(down);
  await pass(down);
  expect([...asked].sort()).toEqual(ids);
  expect(await Promise.all(ids.map(state))).toEqual(ids.map(() => "pending"));
  expect(await alerts()).toEqual([]);
});

it("is given up on after its last try, with the alert", async () => {
  const id = await segment(1);
  const down = async (): Promise<never> => { throw new Error("fetch failed"); };
  for (let n = 0; n < 3; n++) { expect(await state(id)).toBe("pending"); await pass(down, { unreachableAttempts: 3, notReadyRetrySeconds: 0 }); }
  expect(await state(id)).toBe("failed");
  expect(await alerts()).toEqual([["provider_unreachable"]]);
});

it("too large is final the first time", async () => {
  const id = await segment(1);
  await pass(async () => { throw new Error("recording_too_large"); });
  expect(await state(id)).toBe("failed");
  expect(await alerts()).toEqual([["recording_too_large"]]);
});
