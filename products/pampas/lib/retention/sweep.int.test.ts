import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { resetDb } from "@/lib/test/db";
import { db, sql } from "@/lib/db/client";
import { answers, auditEvents, deletionLedger, deliveries, destinations, exports as exportsTable, files, jobOutbox, otpChallenges, recipients, respondentSessions, responses, uploadSessions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { objectExists, putObject } from "@/lib/storage";
import {
  DAY_MS,
  DRAFT_FILE_TTL_MS,
  HOUR_MS,
  enqueueRetentionOnBoot,
  runRetentionSweep,
} from "./sweep";

const NOW = new Date("2026-08-23T12:00:00.000Z");
/** A timestamp `ms` before the fixture clock. */
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "att", key: "att", type: "file_upload", label: "Att", pageId: "p1", validation: {} },
    { id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} },
  ],
  screens: { thankYou: { title: "Thanks" } },
};

let seq = 0;
async function makeForm(retention: { responseDays: number | null; fileDays?: number | null } = { responseDays: null }) {
  const { formId } = await importDefinition(def as never, { key: `ret${seq++}`, name: "Retention", dev: true });
  const { versionId } = await publishForm(formId, { type: "system" }, { retention });
  return { formId, versionId };
}

async function makeResponse(
  f: { formId: string; versionId: string },
  over: Partial<typeof responses.$inferInsert> = {},
): Promise<string> {
  const id = newId("rsp");
  await db.insert(responses).values({ id, formId: f.formId, versionId: f.versionId, resumeTokenHash: `hash-${id}`, ...over });
  return id;
}

/** Insert a file row + its stored object; `sibling` also writes the `-p` re-encode key. */
async function makeFile(
  responseId: string,
  over: Partial<typeof files.$inferInsert> = {},
  opts: { sibling?: boolean } = {},
): Promise<{ id: string; storageKey: string }> {
  const id = newId("fil");
  const storageKey = `files/${responseId}/${id}`;
  await db.insert(files).values({ id, responseId, fieldId: "att", storageKey, name: "a.txt", size: 3, declaredMime: "text/plain", ...over });
  await putObject(storageKey, Buffer.from("abc"));
  if (opts.sibling) await putObject(`${storageKey}-p`, Buffer.from("abc-p"));
  return { id, storageKey };
}

async function makeSession(responseId: string, over: Partial<typeof uploadSessions.$inferInsert> = {}): Promise<string> {
  const id = newId("ups");
  await db.insert(uploadSessions).values({
    id, responseId, fieldId: "att", name: "a.bin", declaredMime: "application/octet-stream",
    declaredSize: 10, expiresAt: ago(HOUR_MS), ...over,
  });
  return id;
}

const ledgerRows = () => db.select().from(deletionLedger);
const sweepAudits = () => db.select().from(auditEvents).where(eq(auditEvents.action, "system.retention_sweep"));

describe("runRetentionSweep", () => {
  beforeEach(resetDb);

  it("boot-enqueues once with the daily boot key", async () => {
    await enqueueRetentionOnBoot(db, NOW);
    await enqueueRetentionOnBoot(db, NOW);
    const jobs = await db.select().from(jobOutbox).where(eq(jobOutbox.kind, "maintenance.retention"));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "pending", payload: {}, idempotencyKey: "maintenance.retention:boot:2026-08-23" });
  });

  it("sweeps expired incomplete sessions (parts inclusive of next_part) and leaves fresh/completed ones", async () => {
    const f = await makeForm();
    const draft = await makeResponse(f);
    const expired = await makeSession(draft, { nextPart: 1, expiresAt: ago(HOUR_MS) });
    // a part object can exist one past next_part when the accepting tx died
    await putObject(`uploads/${expired}/part-0`, Buffer.from("p0"));
    await putObject(`uploads/${expired}/part-1`, Buffer.from("p1"));
    // a complete that crashed between assembly and its DB tx leaves the
    // assembled bytes at the deterministic destKey with no files row
    await putObject(`files/${draft}/${expired}`, Buffer.from("assembled"));
    const fresh = await makeSession(draft, { expiresAt: new Date(NOW.getTime() + HOUR_MS) });
    await putObject(`uploads/${fresh}/part-0`, Buffer.from("p0"));
    const completed = await makeSession(draft, { expiresAt: ago(HOUR_MS), completedAt: ago(2 * HOUR_MS) });

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({ sessions: 1 });

    const left = await db.select({ id: uploadSessions.id }).from(uploadSessions);
    expect(left.map((s) => s.id).sort()).toEqual([completed, fresh].sort());
    expect(await objectExists(`uploads/${expired}/part-0`)).toBe(false);
    expect(await objectExists(`uploads/${expired}/part-1`)).toBe(false);
    expect(await objectExists(`files/${draft}/${expired}`)).toBe(false);
    expect(await objectExists(`uploads/${fresh}/part-0`)).toBe(true);

    const ledger = await ledgerRows();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      kind: "upload_session", targetId: expired, formId: f.formId, reason: "session_expiry",
      storageKeys: [`uploads/${expired}/part-0`, `uploads/${expired}/part-1`, `files/${draft}/${expired}`],
    });
  });

  it("purges file rows + bytes (and -p siblings) off 73h-stale drafts but keeps the draft", async () => {
    const f = await makeForm();
    const stale = await makeResponse(f, { updatedAt: ago(DRAFT_FILE_TTL_MS + HOUR_MS) });
    const staleFile = await makeFile(stale, {}, { sibling: true });
    const freshDraft = await makeResponse(f, { updatedAt: ago(DRAFT_FILE_TTL_MS - HOUR_MS) });
    const freshFile = await makeFile(freshDraft);

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({ draftFiles: 1 });

    expect(await db.select().from(files)).toHaveLength(1); // fresh draft's file only
    expect((await db.select({ id: responses.id }).from(responses)).map((r) => r.id).sort()).toEqual([freshDraft, stale].sort());
    expect(await objectExists(staleFile.storageKey)).toBe(false);
    expect(await objectExists(`${staleFile.storageKey}-p`)).toBe(false);
    expect(await objectExists(freshFile.storageKey)).toBe(true);

    const ledger = await ledgerRows();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ kind: "file", targetId: staleFile.id, formId: f.formId, reason: "draft_expiry", storageKeys: [staleFile.storageKey] });
  });

  it("hard-deletes 31-day-stale drafts with one ledger row aggregating their file keys", async () => {
    const f = await makeForm();
    const dead = await makeResponse(f, { updatedAt: ago(31 * DAY_MS) });
    const fileA = await makeFile(dead, {}, { sibling: true });
    const fileB = await makeFile(dead);
    await db.insert(answers).values({ id: newId("ans"), responseId: dead, formId: f.formId, versionId: f.versionId, fieldId: "note", fieldKey: "note", text: "hi" });
    const live = await makeResponse(f, { updatedAt: ago(29 * DAY_MS) });

    const counts = await runRetentionSweep("job_ret", NOW);
    // the dead draft is fully swept by the drafts step; its 29-day sibling only loses its (nonexistent) files
    expect(counts.drafts).toBe(1);

    expect((await db.select({ id: responses.id }).from(responses)).map((r) => r.id)).toEqual([live]);
    expect(await db.select().from(files)).toHaveLength(0);
    expect(await db.select().from(answers)).toHaveLength(0);
    expect(await objectExists(fileA.storageKey)).toBe(false);
    expect(await objectExists(`${fileA.storageKey}-p`)).toBe(false);
    expect(await objectExists(fileB.storageKey)).toBe(false);

    const draftRows = (await ledgerRows()).filter((l) => l.kind === "draft");
    expect(draftRows).toHaveLength(1);
    expect(draftRows[0]).toMatchObject({ targetId: dead, formId: f.formId, reason: "draft_expiry" });
    expect(draftRows[0].storageKeys.sort()).toEqual([fileA.storageKey, fileB.storageKey].sort());
  });

  it("reads draft retention days from instance_settings", async () => {
    await sql`INSERT INTO instance_settings (id, draft_retention_days) VALUES ('default', 10)
              ON CONFLICT (id) DO UPDATE SET draft_retention_days = 10`;
    try {
      const f = await makeForm();
      const dead = await makeResponse(f, { updatedAt: ago(11 * DAY_MS) });
      const live = await makeResponse(f, { updatedAt: ago(9 * DAY_MS) });
      const counts = await runRetentionSweep("job_ret", NOW);
      expect(counts).toEqual({ drafts: 1 });
      const left = (await db.select({ id: responses.id }).from(responses)).map((r) => r.id);
      expect(left).toEqual([live]);
      expect((await ledgerRows())[0]).toMatchObject({ kind: "draft", targetId: dead });
    } finally {
      await sql`UPDATE instance_settings SET draft_retention_days = 30 WHERE id = 'default'`;
    }
  });

  it("deletes ready exports past retention_at and leaves pending/future ones", async () => {
    const f = await makeForm();
    const gone = newId("exp");
    await db.insert(exportsTable).values({ id: gone, formId: f.formId, kind: "csv", status: "ready", storageKey: `exports/${gone}.csv`, retentionAt: ago(HOUR_MS) });
    await putObject(`exports/${gone}.csv`, Buffer.from("a,b\n"));
    const future = newId("exp");
    await db.insert(exportsTable).values({ id: future, formId: f.formId, kind: "csv", status: "ready", storageKey: `exports/${future}.csv`, retentionAt: new Date(NOW.getTime() + HOUR_MS) });
    await putObject(`exports/${future}.csv`, Buffer.from("a,b\n"));
    const pending = newId("exp");
    await db.insert(exportsTable).values({ id: pending, formId: f.formId, kind: "csv", status: "pending" });

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({ exports: 1 });

    const left = (await db.select({ id: exportsTable.id }).from(exportsTable)).map((e) => e.id);
    expect(left.sort()).toEqual([future, pending].sort());
    expect(await objectExists(`exports/${gone}.csv`)).toBe(false);
    expect(await objectExists(`exports/${future}.csv`)).toBe(true);

    const ledger = await ledgerRows();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ kind: "export", targetId: gone, formId: f.formId, reason: "export_retention", storageKeys: [`exports/${gone}.csv`] });
  });

  it("drops exports stuck pending or failed past a week, sparing younger ones", async () => {
    const f = await makeForm();
    const stalePending = newId("exp");
    const staleFailed = newId("exp");
    const young = newId("exp");
    await db.insert(exportsTable).values([
      { id: stalePending, formId: f.formId, kind: "csv", status: "pending", createdAt: ago(8 * DAY_MS) },
      { id: staleFailed, formId: f.formId, kind: "csv", status: "failed", createdAt: ago(8 * DAY_MS) },
      { id: young, formId: f.formId, kind: "csv", status: "failed", createdAt: ago(6 * DAY_MS) },
    ]);

    expect(await runRetentionSweep("job_ret", NOW)).toEqual({ exports: 2 });
    expect((await db.select({ id: exportsTable.id }).from(exportsTable)).map((e) => e.id)).toEqual([young]);
    expect((await ledgerRows()).map((l) => l.targetId).sort()).toEqual([stalePending, staleFailed].sort());
  });

  it("erasing a response drops the form's ready exports, which could still hold it", async () => {
    const f = await makeForm({ responseDays: 7 });
    await makeResponse(f, { status: "submitted", submittedAt: ago(8 * DAY_MS) });
    const ready = newId("exp");
    await db.insert(exportsTable).values({ id: ready, formId: f.formId, kind: "csv", status: "ready", storageKey: `exports/${ready}.csv`, retentionAt: new Date(NOW.getTime() + DAY_MS) });
    await putObject(`exports/${ready}.csv`, Buffer.from("a,b\n"));

    expect(await runRetentionSweep("job_ret", NOW)).toEqual({ responses: 1 });
    expect(await db.select().from(exportsTable)).toHaveLength(0);
    expect(await objectExists(`exports/${ready}.csv`)).toBe(false);
    expect((await ledgerRows()).find((l) => l.targetId === ready)).toMatchObject({ kind: "export", reason: "response_deleted", storageKeys: [`exports/${ready}.csv`] });
  });

  it("purges files past retention_at: purged_at stamped, row kept, bytes + sibling gone", async () => {
    const f = await makeForm(); // responseDays null — response retention must not interfere
    const rsp = await makeResponse(f, { status: "submitted", submittedAt: ago(DAY_MS) });
    const due = await makeFile(rsp, { retentionAt: ago(HOUR_MS) }, { sibling: true });
    const notDue = await makeFile(rsp, { retentionAt: new Date(NOW.getTime() + HOUR_MS) });
    const keepForever = await makeFile(rsp); // retention_at NULL = keep

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({ files: 1 });

    const rows = await db.select().from(files);
    expect(rows).toHaveLength(3); // the purged row SURVIVES (the { expired } view)
    const purged = rows.find((r) => r.id === due.id)!;
    expect(purged.purgedAt?.toISOString()).toBe(NOW.toISOString());
    expect(rows.filter((r) => r.id !== due.id).every((r) => r.purgedAt === null)).toBe(true);
    expect(await objectExists(due.storageKey)).toBe(false);
    expect(await objectExists(`${due.storageKey}-p`)).toBe(false);
    expect(await objectExists(notDue.storageKey)).toBe(true);
    expect(await objectExists(keepForever.storageKey)).toBe(true);

    const ledger = await ledgerRows();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ kind: "file", targetId: due.id, formId: f.formId, reason: "retention", storageKeys: [due.storageKey] });

    // idempotent: a second run finds nothing (purged_at filters the row out)
    expect(await runRetentionSweep("job_ret2", NOW)).toEqual({});
  });

  it("hard-deletes submitted/edited responses past the form's responseDays, cascading answers + files", async () => {
    const f = await makeForm({ responseDays: 7 });
    const oldSubmitted = await makeResponse(f, { status: "submitted", submittedAt: ago(8 * DAY_MS) });
    const file = await makeFile(oldSubmitted, { retentionAt: new Date(NOW.getTime() + DAY_MS) }, { sibling: true });
    await db.insert(answers).values({ id: newId("ans"), responseId: oldSubmitted, formId: f.formId, versionId: f.versionId, fieldId: "note", fieldKey: "note", text: "hi" });
    const oldEdited = await makeResponse(f, { status: "edited", submittedAt: ago(9 * DAY_MS), editedAt: ago(8 * DAY_MS) });
    const freshSubmitted = await makeResponse(f, { status: "submitted", submittedAt: ago(6 * DAY_MS) });

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({ responses: 2 });

    expect((await db.select({ id: responses.id }).from(responses)).map((r) => r.id)).toEqual([freshSubmitted]);
    expect(await db.select().from(answers)).toHaveLength(0);
    expect(await db.select().from(files)).toHaveLength(0);
    expect(await objectExists(file.storageKey)).toBe(false);
    expect(await objectExists(`${file.storageKey}-p`)).toBe(false);

    const ledger = await ledgerRows();
    expect(ledger).toHaveLength(2);
    const forOld = ledger.find((l) => l.targetId === oldSubmitted)!;
    expect(forOld).toMatchObject({ kind: "response", formId: f.formId, reason: "retention", storageKeys: [file.storageKey] });
    expect(ledger.find((l) => l.targetId === oldEdited)).toMatchObject({ kind: "response", reason: "retention", storageKeys: [] });
  });

  it("erases past-retention responses as a manual delete does: audited, response.deleted sent before the row goes", async () => {
    const f = await makeForm({ responseDays: 7 });
    await db.insert(destinations).values({
      id: newId("dst"),
      formId: f.formId,
      type: "webhook",
      config: { type: "webhook", url: "http://127.0.0.1:9/hook", events: ["response.deleted"], secretEnc: encryptSecret("whsec_test_0123456789abcdef"), profile: "den" },
    });
    const old = await makeResponse(f, { status: "submitted", submittedAt: ago(8 * DAY_MS) });
    const spam = await makeResponse(f, { status: "submitted", submittedAt: ago(8 * DAY_MS), suspectedSpam: true });

    // Run 1: both tombstoned under the system actor; only the non-spam one signals, so it waits for its delivery.
    expect(await runRetentionSweep("job_ret", NOW)).toEqual({ responses: 1 });
    expect((await db.select({ id: responses.id }).from(responses)).map((r) => r.id)).toEqual([old]);
    const signal = await db.select().from(deliveries).where(eq(deliveries.responseId, old));
    expect(signal).toHaveLength(1);
    expect(signal[0]).toMatchObject({ event: "response.deleted", status: "pending" });
    const audits = await db.select().from(auditEvents).where(eq(auditEvents.action, "response.delete"));
    expect(audits.map((a) => a.targetId).sort()).toEqual([old, spam].sort());
    expect(audits.every((a) => a.actorType === "system" && a.meta.reason === "retention")).toBe(true);
    expect((await ledgerRows()).map((l) => l.targetId)).toEqual([spam]);

    // Run 2: still pending, still waiting. Run 3: delivered, so the hard delete goes, with no second signal.
    expect(await runRetentionSweep("job_ret2", NOW)).toEqual({});
    await db.update(deliveries).set({ status: "delivered" }).where(eq(deliveries.responseId, old));
    expect(await runRetentionSweep("job_ret3", NOW)).toEqual({ responses: 1 });
    expect(await db.select().from(responses)).toHaveLength(0);
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "response.delete"))).toHaveLength(2);
  });

  it("a stuck deletion signal holds the hard delete one day at most", async () => {
    const f = await makeForm({ responseDays: 7 });
    const rsp = await makeResponse(f, { status: "submitted", submittedAt: ago(8 * DAY_MS), deletedAt: ago(DAY_MS + HOUR_MS) });
    const [dst] = await db.insert(destinations).values({
      id: newId("dst"),
      formId: f.formId,
      type: "webhook",
      config: { type: "webhook", url: "http://127.0.0.1:9/hook", events: ["response.deleted"], secretEnc: encryptSecret("whsec_test_0123456789abcdef"), profile: "den" },
    }).returning();
    await db.insert(deliveries).values({ id: newId("dlv"), destinationId: dst.id, event: "response.deleted", responseId: rsp });
    expect(await runRetentionSweep("job_ret", NOW)).toEqual({ responses: 1 });
    expect(await db.select().from(responses)).toHaveLength(0);
  });

  it("sweeps nothing on a form with responseDays null", async () => {
    const f = await makeForm({ responseDays: null });
    await makeResponse(f, { status: "submitted", submittedAt: ago(400 * DAY_MS) });
    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({});
    expect(await db.select().from(responses)).toHaveLength(1);
    expect(await ledgerRows()).toHaveLength(0);
    expect(await sweepAudits()).toHaveLength(0);
  });

  it("hard-deletes tombstones after the 30-day grace, sparing younger ones", async () => {
    const f = await makeForm(); // responseDays null — only the tombstone step applies
    const oldTomb = await makeResponse(f, { status: "submitted", submittedAt: ago(60 * DAY_MS), deletedAt: ago(31 * DAY_MS) });
    const tombFile = await makeFile(oldTomb, {}, { sibling: true });
    const youngTomb = await makeResponse(f, { status: "submitted", submittedAt: ago(60 * DAY_MS), deletedAt: ago(29 * DAY_MS) });

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({ tombstones: 1 });

    expect((await db.select({ id: responses.id }).from(responses)).map((r) => r.id)).toEqual([youngTomb]);
    expect(await objectExists(tombFile.storageKey)).toBe(false);
    expect(await objectExists(`${tombFile.storageKey}-p`)).toBe(false);

    const ledger = await ledgerRows();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ kind: "response", targetId: oldTomb, formId: f.formId, reason: "tombstone", storageKeys: [tombFile.storageKey] });
  });

  it("writes ONE audit with the nonzero counts and always enqueues its +1h successor", async () => {
    const f = await makeForm();
    const draft = await makeResponse(f);
    await makeSession(draft, { expiresAt: ago(HOUR_MS) });

    const counts = await runRetentionSweep("job_ret_1", NOW);
    expect(counts).toEqual({ sessions: 1 });

    const audits = await sweepAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "system", actorId: null, meta: { sessions: 1 } });
    expect(Object.keys(audits[0].meta)).toEqual(["sessions"]);

    let successors = await db.select().from(jobOutbox).where(eq(jobOutbox.kind, "maintenance.retention"));
    expect(successors).toHaveLength(1);
    expect(successors[0]).toMatchObject({ status: "pending", idempotencyKey: "maintenance.retention:after:job_ret_1" });
    expect(successors[0].runAt.toISOString()).toBe("2026-08-23T13:00:00.000Z");

    // a zero-count run audits nothing but still reschedules
    expect(await runRetentionSweep("job_ret_2", NOW)).toEqual({});
    expect(await sweepAudits()).toHaveLength(1);
    successors = await db.select().from(jobOutbox).where(eq(jobOutbox.kind, "maintenance.retention"));
    expect(successors.map((j) => j.idempotencyKey).sort()).toEqual([
      "maintenance.retention:after:job_ret_1",
      "maintenance.retention:after:job_ret_2",
    ]);
  });

  it("a run that throws still queues its successor, once across retries", async () => {
    const f = await makeForm({ responseDays: 30 });
    // A malformed retention setting makes the responses step throw.
    await sql`UPDATE forms SET settings = jsonb_set(settings, '{retention,responseDays}', '"soon"') WHERE id = ${f.formId}`;
    await expect(runRetentionSweep("job_ret_bad", NOW)).rejects.toThrow();
    await expect(runRetentionSweep("job_ret_bad", NOW)).rejects.toThrow();
    const jobs = await db.select().from(jobOutbox).where(eq(jobOutbox.kind, "maintenance.retention"));
    expect(jobs.map((j) => j.idempotencyKey)).toEqual(["maintenance.retention:after:job_ret_bad"]);
  });

  it("a boot while the chain awaits a retry or is mid-run adds no second chain", async () => {
    for (const status of ["failed", "running"]) {
      await resetDb();
      await enqueueRetentionOnBoot(db, NOW);
      await db.update(jobOutbox).set({ status });
      await enqueueRetentionOnBoot(db, new Date(NOW.getTime() + DAY_MS));
      const jobs = await db.select().from(jobOutbox).where(eq(jobOutbox.kind, "maintenance.retention"));
      expect(jobs).toHaveLength(1);
    }
  });
});

async function makeRecipient(formId: string, over: Partial<typeof recipients.$inferInsert> = {}): Promise<string> {
  const id = newId("rcp");
  await db.insert(recipients).values({ id, formId, email: `${id}@client.com`, name: "Anna", tokenHash: `tok-${id}`, ...over });
  return id;
}

async function makeRespondentSession(
  recipientId: string,
  formId: string,
  over: Partial<typeof respondentSessions.$inferInsert> = {},
): Promise<string> {
  const id = newId("rss");
  await db.insert(respondentSessions).values({
    id, tokenHash: `sess-${id}`, recipientId, formId, verifiedEmail: "anna@client.com",
    expiresAt: new Date(NOW.getTime() + HOUR_MS), ...over,
  });
  return id;
}

async function makeChallenge(recipientId: string, over: Partial<typeof otpChallenges.$inferInsert> = {}): Promise<string> {
  const id = newId("otp");
  await db.insert(otpChallenges).values({
    id, recipientId, codeHash: `code-${id}`, expiresAt: new Date(NOW.getTime() + 10 * 60_000), ...over,
  });
  return id;
}

describe("runRetentionSweep — recipients reach", () => {
  beforeEach(resetDb);

  it("deletes respondent sessions a day past expiry or revocation, keeping fresh and just-expired ones", async () => {
    const f = await makeForm();
    const rcp = await makeRecipient(f.formId);
    await makeRespondentSession(rcp, f.formId, { expiresAt: ago(DAY_MS + HOUR_MS) });
    await makeRespondentSession(rcp, f.formId, { revokedAt: ago(25 * HOUR_MS) });
    const justExpired = await makeRespondentSession(rcp, f.formId, { expiresAt: ago(HOUR_MS) });
    const live = await makeRespondentSession(rcp, f.formId);

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({ respondentSessions: 2 });

    const left = (await db.select({ id: respondentSessions.id }).from(respondentSessions)).map((s) => s.id);
    expect(left.sort()).toEqual([justExpired, live].sort());
    expect(await ledgerRows()).toHaveLength(0); // auth state, no content — never ledgered (ruling 11)
  });

  it("deletes OTP challenges older than 24h ONLY — the 6/24h cap COUNT stays exact", async () => {
    const f = await makeForm();
    const rcp = await makeRecipient(f.formId);
    await makeChallenge(rcp, { issuedAt: ago(25 * HOUR_MS) });
    const inWindow = await makeChallenge(rcp, { issuedAt: ago(23 * HOUR_MS) });

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({ otpChallenges: 1 });

    const left = await db.select().from(otpChallenges);
    expect(left.map((c) => c.id)).toEqual([inWindow]);
    // Task 4's cap counts rows issued in the last 24 h — the 23 h row must still be there to count
    expect(left.filter((c) => c.issuedAt > ago(24 * HOUR_MS))).toHaveLength(1);
    expect(await ledgerRows()).toHaveLength(0);
  });

  it("flips overdue created/sent/opened/started recipients to expired, sparing submitted ones", async () => {
    const f = await makeForm();
    const due = await makeRecipient(f.formId, { status: "sent", expiresAt: ago(DAY_MS), updatedAt: ago(2 * DAY_MS) });
    const submitted = await makeRecipient(f.formId, { status: "submitted", expiresAt: ago(DAY_MS), updatedAt: ago(2 * DAY_MS) });
    const future = await makeRecipient(f.formId, { status: "sent", expiresAt: new Date(NOW.getTime() + DAY_MS) });

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({ recipientsExpired: 1 });

    const rows = await db.select().from(recipients);
    const flipped = rows.find((r) => r.id === due)!;
    expect(flipped.status).toBe("expired");
    expect(flipped.updatedAt.toISOString()).toBe(NOW.toISOString());
    expect(rows.find((r) => r.id === submitted)!.status).toBe("submitted");
    expect(rows.find((r) => r.id === future)!.status).toBe("sent");
    expect(await ledgerRows()).toHaveLength(0); // a flip, not an erasure
  });

  it("purges recipients past the form's responseDays from the later of expires_at and updated_at, ledgered", async () => {
    const f = await makeForm({ responseDays: 365 });
    const stale = await makeRecipient(f.formId, { status: "submitted", updatedAt: ago(366 * DAY_MS) });
    const heldByExpiry = await makeRecipient(f.formId, { status: "submitted", updatedAt: ago(366 * DAY_MS), expiresAt: ago(100 * DAY_MS) });
    const rsp = await makeResponse(f, { status: "submitted", submittedAt: ago(DAY_MS), recipientId: stale });
    await makeRespondentSession(stale, f.formId);

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({ recipientsPurged: 1 });

    expect((await db.select({ id: recipients.id }).from(recipients)).map((r) => r.id)).toEqual([heldByExpiry]);
    expect(await db.select().from(respondentSessions)).toHaveLength(0); // cascaded with the recipient
    const [linked] = await db.select({ recipientId: responses.recipientId }).from(responses).where(eq(responses.id, rsp));
    expect(linked.recipientId).toBeNull(); // SET NULL — the response itself survives on its own clock

    const ledger = await ledgerRows();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ kind: "recipient", targetId: stale, formId: f.formId, reason: "retention", storageKeys: [] });
  });

  it("purges no recipients on a form with responseDays null", async () => {
    const f = await makeForm({ responseDays: null });
    await makeRecipient(f.formId, { status: "submitted", updatedAt: ago(400 * DAY_MS) });

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({});
    expect(await db.select().from(recipients)).toHaveLength(1);
    expect(await ledgerRows()).toHaveLength(0);
  });

  it("hard delete nulls the addressed recipient's PII but keeps the row, status and timestamps", async () => {
    const f = await makeForm(); // responseDays null — only the tombstone step erases here
    const updatedAt = ago(40 * DAY_MS);
    const rcp = await makeRecipient(f.formId, { status: "submitted", prefill: { company: "Acme" }, updatedAt });
    await makeResponse(f, { status: "submitted", submittedAt: ago(60 * DAY_MS), deletedAt: ago(31 * DAY_MS), recipientId: rcp });

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({ tombstones: 1 });

    const [row] = await db.select().from(recipients);
    expect(row).toMatchObject({ id: rcp, email: null, name: null, prefill: {}, status: "submitted" });
    expect(row.updatedAt.toISOString()).toBe(updatedAt.toISOString());

    const ledger = await ledgerRows();
    expect(ledger).toHaveLength(1); // the response's row only — the recipient keeps its row, nothing to ledger
    expect(ledger[0]).toMatchObject({ kind: "response", reason: "tombstone" });
  });

  it("the run's ONE audit carries the new counts", async () => {
    const purgeForm = await makeForm({ responseDays: 365 });
    const flipForm = await makeForm();
    const rcp = await makeRecipient(flipForm.formId, { status: "sent", expiresAt: ago(2 * DAY_MS) });
    await makeRespondentSession(rcp, flipForm.formId, { expiresAt: ago(25 * HOUR_MS) });
    await makeChallenge(rcp, { issuedAt: ago(25 * HOUR_MS) });
    await makeRecipient(purgeForm.formId, { status: "submitted", updatedAt: ago(366 * DAY_MS) });

    const counts = await runRetentionSweep("job_ret", NOW);
    expect(counts).toEqual({ respondentSessions: 1, otpChallenges: 1, recipientsExpired: 1, recipientsPurged: 1 });

    const audits = await sweepAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0].meta).toEqual({ respondentSessions: 1, otpChallenges: 1, recipientsExpired: 1, recipientsPurged: 1 });
  });
});
