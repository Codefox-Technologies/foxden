import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { sql as dsql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * DI A3: the retention sweep serializes with the two writers its eligibility
 * depends on — the tenant's recording policy (including the no-row default)
 * and the recording's legal hold. Each test opens the race the review names:
 * a write landing between the sweep's eligibility check and its unlink.
 */
const gap = vi.hoisted(() => ({ during: null as null | (() => Promise<void>) }));
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, unlink: async (file: string) => { await gap.during?.(); return actual.unlink(file); } };
});

const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const { callFixture } = await import("@/lib/test/calls");
const { ensureProfileV } = await import("@/lib/engine/voicemail");
const { sweepRecordingRetention } = await import("./retention");
const { putRecordingPolicy } = await import("@/lib/admin/recording-policy");

let f: Awaited<ReturnType<typeof callFixture>>;
const ADMIN = "usr_adminxxxxxxxxxxx";
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/**
 * Whether a racing write is seen waiting on a lock in this database (true) before `finished()` says it went through
 * (false): a positive proof that it is held, where a fixed sleep only said "not committed yet" (and, under load, could say
 * so of a write nothing held). As worker.int's `waitForLock`.
 */
async function waitsOnALock(finished: () => boolean): Promise<boolean> {
  for (let i = 0; i < 250; i++) {
    if (finished()) return false;
    const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`;
    if (n > 0) return true;
    await sleep(20);
  }
  throw new Error("the racing write neither waited on a lock nor finished within 5 s");
}
beforeEach(async () => {
  f = await callFixture();
  gap.during = null;
  await db.insert(schema.users).values({ id: ADMIN, email: "admin@cape.test", name: "Ada Admin", role: "admin" });
});

async function segment(id: string, ageDays: number) {
  const interactionId = `int_${id.slice(4)}`, recordingId = `rec_${id.slice(4)}`, storageKey = `recordings/${id}.wav`;
  await db.insert(schema.interactions).values({ id: interactionId, tenantId: f.tenantId, clientId: "cli_calls", direction: "inbound", state: "closed", closedAt: new Date() });
  await db.transaction(tx => ensureProfileV(tx));
  await db.insert(schema.recordings).values({ id: recordingId, interactionId, profileId: "twilio-v-voicemail", mode: "auto", policyVersion: "t",
    noticeRequirement: "t", retentionClass: "t", legalHold: "no", state: "imported" });
  await mkdir(path.join(env().STORAGE_DIR, "recordings"), { recursive: true });
  await writeFile(path.join(env().STORAGE_DIR, storageKey), Buffer.from("RIFF-test"));
  await db.insert(schema.recordingSegments).values({ id, recordingId, profileId: "twilio-v-voicemail", declaredChannels: 1, channelMap: { "1": "customer" },
    importState: "imported", storageKey, sha256: "ab".repeat(32) });
  await db.execute(dsql`UPDATE recording_segments SET created_at = clock_timestamp() - ${ageDays} * interval '1 day' WHERE id = ${id}`);
  return { recordingId, file: () => existsSync(path.join(env().STORAGE_DIR, storageKey)) };
}
const admin = { userId: ADMIN, req: new Request("https://calls.test.invalid/api/admin/recording-policy", { headers: { "user-agent": "t" } }) };

describe("DI A3: retention serializes with the policy and the legal hold it relies on", () => {
  it.each([true, false])("a policy save cannot commit inside the sweep's check-to-delete window (policy row exists: %s)", async hasRow => {
    // With no row the 365-day default applies, so the segment is made older than that.
    if (hasRow) await db.insert(schema.recordingPolicies).values({ tenantId: f.tenantId, recordCalls: true, retentionDays: 30 });
    await segment("rsg_racexxxxxxxxxxxx", hasRow ? 100 : 400);
    let saved = false, save: Promise<unknown> | null = null;
    gap.during = async () => {
      gap.during = null;
      save = putRecordingPolicy(admin, f.tenantId, { recordCalls: true, retentionDays: 3650 }).then(r => { saved = true; return r; });
      // The sweep decided "due" under the old policy; a new one must wait for it, not commit since.
      expect(await waitsOnALock(() => saved)).toBe(true);
      expect(saved).toBe(false);
    };
    expect(await sweepRecordingRetention(f.worker.engine, { storageDir: env().STORAGE_DIR })).toEqual({ deleted: 1, skipped: 0 });
    await save;
    expect(saved).toBe(true);
  });

  it("a policy save already in flight is waited for, and the sweep then keeps the audio it now requires", async () => {
    await db.insert(schema.recordingPolicies).values({ tenantId: f.tenantId, recordCalls: true, retentionDays: 30 });
    const seg = await segment("rsg_keptxxxxxxxxxxxx", 100);
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    let started!: () => void;
    const inside = new Promise<void>(r => { started = r; });
    // A policy writer holding its transaction open: exactly what `putRecordingPolicy` takes, then its update.
    const writer = sql.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`cape/recording-policy/${f.tenantId}`}, 0))`;
      await tx`UPDATE recording_policies SET retention_days = 365 WHERE tenant_id = ${f.tenantId}`;
      started();
      await held;
    });
    await inside;
    let swept = false;
    const sweep = sweepRecordingRetention(f.worker.engine, { storageDir: env().STORAGE_DIR }).finally(() => { swept = true; });
    try { expect(await waitsOnALock(() => swept)).toBe(true); } finally { release(); await writer; }
    expect(await sweep).toEqual({ deleted: 0, skipped: 1 });
    expect(seg.file()).toBe(true);
  });

  it("a legal hold committed while the sweep was deciding is honoured", async () => {
    await db.insert(schema.recordingPolicies).values({ tenantId: f.tenantId, recordCalls: true, retentionDays: 30 });
    const seg = await segment("rsg_holdxxxxxxxxxxxx", 100);
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    let started!: () => void;
    const inside = new Promise<void>(r => { started = r; });
    const writer = sql.begin(async tx => {
      await tx`UPDATE recordings SET legal_hold = 'yes' WHERE id = ${seg.recordingId}`;
      started();
      await held;
    });
    await inside;
    let swept = false;
    const sweep = sweepRecordingRetention(f.worker.engine, { storageDir: env().STORAGE_DIR }).finally(() => { swept = true; });
    try { expect(await waitsOnALock(() => swept)).toBe(true); } finally { release(); await writer; }
    expect(await sweep).toEqual({ deleted: 0, skipped: 1 });
    expect(seg.file()).toBe(true);
    // And a hold that lands inside the check-to-delete window must wait for the deletion.
    await db.execute(dsql`UPDATE recordings SET legal_hold = 'no' WHERE id = ${seg.recordingId}`);
    let holdCommitted = false, hold: Promise<unknown> | null = null;
    gap.during = async () => {
      gap.during = null;
      hold = db.execute(dsql`UPDATE recordings SET legal_hold = 'yes' WHERE id = ${seg.recordingId}`).then(() => { holdCommitted = true; });
      expect(await waitsOnALock(() => holdCommitted)).toBe(true);
      expect(holdCommitted).toBe(false);
    };
    expect(await sweepRecordingRetention(f.worker.engine, { storageDir: env().STORAGE_DIR })).toEqual({ deleted: 1, skipped: 0 });
    await hold;
  });
});
