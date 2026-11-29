import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { answers, auditEvents, deletionLedger, deliveries, destinations, files, jobOutbox, recipients, responses } from "@/lib/db/schema";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { addRecipients, listRecipients } from "@/lib/recipients/service";
import { objectExists, putObject } from "@/lib/storage";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { resetDb } from "@/lib/test/db";
import contact from "../../templates/contact.json";
import { enqueuePurgeTestOnBoot, purgeTestResponses } from "./maintenance";

describe("maintenance.purge_test", () => {
  beforeEach(resetDb);

  it("boot-enqueues once per day and recovers from a dead prior-day job", async () => {
    const firstDay = new Date("2026-08-21T12:00:00.000Z");
    await enqueuePurgeTestOnBoot(db, firstDay);
    await enqueuePurgeTestOnBoot(db, firstDay);

    let jobs = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.kind, "maintenance.purge_test"));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      status: "pending",
      payload: {},
      idempotencyKey: "maintenance.purge_test:boot:2026-08-21",
    });

    await db.update(jobOutbox).set({ status: "dead" }).where(eq(jobOutbox.id, jobs[0].id));
    await enqueuePurgeTestOnBoot(db, new Date("2026-08-22T12:00:00.000Z"));

    jobs = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.kind, "maintenance.purge_test"));
    expect(jobs).toHaveLength(2);
    expect(jobs.map((job) => job.idempotencyKey).sort()).toEqual([
      "maintenance.purge_test:boot:2026-08-21",
      "maintenance.purge_test:boot:2026-08-22",
    ]);
  });

  it("deletes only test responses older than 24 hours, audits the count, and schedules one successor", async () => {
    const { formId } = await importDefinition(contact, {
      key: "contact",
      name: "Contact",
      dev: true,
    });
    const { versionId } = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const now = new Date("2026-08-21T12:00:00.000Z");
    await db.insert(responses).values([
      {
        id: "rsp_old_test",
        formId,
        versionId,
        status: "submitted",
        resumeTokenHash: "old-test",
        startedAt: new Date("2026-08-20T11:59:59.000Z"),
        testMode: true,
      },
      {
        id: "rsp_recent_test",
        formId,
        versionId,
        status: "submitted",
        resumeTokenHash: "recent-test",
        startedAt: new Date("2026-08-20T13:00:00.000Z"),
        testMode: true,
      },
      {
        id: "rsp_old_live",
        formId,
        versionId,
        status: "submitted",
        resumeTokenHash: "old-live",
        startedAt: new Date("2026-08-19T12:00:00.000Z"),
        testMode: false,
      },
    ]);
    await db.insert(answers).values({
      id: "ans_old_test",
      responseId: "rsp_old_test",
      formId,
      versionId,
      fieldId: "name",
      fieldKey: "name",
      value: "Test respondent",
      text: "Test respondent",
    });

    expect(await purgeTestResponses("job_current", now)).toBe(1);
    expect(await purgeTestResponses("job_current", now)).toBe(0);

    const remaining = await db.select({ id: responses.id }).from(responses);
    expect(remaining.map((row) => row.id).sort()).toEqual([
      "rsp_old_live",
      "rsp_recent_test",
    ]);
    expect(await db.select().from(answers)).toEqual([]);

    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "system.purge_test"));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorType: "system",
      actorId: null,
      targetType: null,
      targetId: null,
      meta: { purged: 1 },
    });
    expect(Object.keys(audits[0].meta)).toEqual(["purged"]);

    const successors = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.kind, "maintenance.purge_test"));
    expect(successors).toHaveLength(1);
    expect(successors[0]).toMatchObject({
      status: "pending",
      idempotencyKey: "maintenance.purge_test:after:job_current",
    });
    expect(successors[0].runAt.toISOString()).toBe("2026-08-22T12:00:00.000Z");
  });

  it("erases a purged test response's stored files and ledgers it like any hard delete", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    const { versionId } = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const now = new Date("2026-08-21T12:00:00.000Z");
    await db.insert(responses).values({
      id: "rsp_old_test",
      formId,
      versionId,
      status: "submitted",
      resumeTokenHash: "old-test",
      startedAt: new Date("2026-08-19T12:00:00.000Z"),
      testMode: true,
    });
    const storageKey = "files/rsp_old_test/fil_t1";
    await putObject(storageKey, Buffer.from("abc"));
    await putObject(`${storageKey}-p`, Buffer.from("abc-p"));
    await db.insert(files).values({ id: "fil_t1", responseId: "rsp_old_test", fieldId: "name", storageKey, name: "a.txt", size: 3, declaredMime: "text/plain" });

    expect(await purgeTestResponses("job_current", now)).toBe(1);

    expect(await db.select().from(files)).toEqual([]);
    expect(await objectExists(storageKey)).toBe(false);
    expect(await objectExists(`${storageKey}-p`)).toBe(false);
    const ledger = await db.select().from(deletionLedger);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ kind: "response", targetId: "rsp_old_test", formId, reason: "test_purge", storageKeys: [storageKey] });
  });

  it("a purged test response leaves its recipient's address and prefill alone", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    const { versionId } = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await addRecipients(formId, { type: "user", id: "usr_test" }, [{ email: "real@client.com", name: "Real" }], { authMode: "link", singleUse: false, prefill: { plan: "pro" } });
    const [r] = await listRecipients(formId);
    await db.insert(responses).values({
      id: "rsp_rcp_test", formId, versionId, recipientId: r.id, status: "draft", resumeTokenHash: "rcp-test",
      startedAt: new Date("2026-08-19T12:00:00.000Z"), testMode: true,
    });
    expect(await purgeTestResponses("job_current", new Date("2026-08-21T12:00:00.000Z"))).toBe(1);
    const [after] = await db.select().from(recipients).where(eq(recipients.id, r.id));
    expect(after).toMatchObject({ email: "real@client.com", name: "Real", prefill: { plan: "pro" } });
  });

  it("a purged test response that reached a destination sends it response.deleted first, as a manual delete does", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    const { versionId } = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.insert(destinations).values({
      id: "dst_hook", formId, type: "webhook",
      config: { type: "webhook", url: "http://127.0.0.1:9/hook", events: ["response.deleted"], secretEnc: encryptSecret("whsec_test_0123456789abcdef"), profile: "den" },
    });
    const startedAt = new Date("2026-08-19T12:00:00.000Z");
    await db.insert(responses).values([
      { id: "rsp_sub_test", formId, versionId, status: "submitted", resumeTokenHash: "sub-test", startedAt, testMode: true },
      { id: "rsp_draft_test", formId, versionId, status: "draft", resumeTokenHash: "draft-test", startedAt, testMode: true },
    ]);
    const now = new Date("2026-08-21T12:00:00.000Z");

    // The draft never reached a destination and goes now; the submitted one waits for its signal.
    expect(await purgeTestResponses("job_1", now)).toBe(1);
    expect((await db.select({ id: responses.id }).from(responses)).map((r) => r.id)).toEqual(["rsp_sub_test"]);
    expect(await db.select({ event: deliveries.event, status: deliveries.status }).from(deliveries)).toEqual([{ event: "response.deleted", status: "pending" }]);
    const [audit] = await db.select().from(auditEvents).where(eq(auditEvents.action, "response.delete"));
    expect(audit).toMatchObject({ actorType: "system", targetId: "rsp_sub_test", meta: { formId, reason: "test_purge" } });

    await db.update(deliveries).set({ status: "delivered" });
    expect(await purgeTestResponses("job_2", now)).toBe(1);
    expect(await db.select().from(responses)).toEqual([]);
  });

  it("a boot while the chain awaits a retry or is mid-run adds no second chain", async () => {
    for (const status of ["failed", "running"]) {
      await resetDb();
      await enqueuePurgeTestOnBoot(db, new Date("2026-08-21T12:00:00.000Z"));
      await db.update(jobOutbox).set({ status });
      await enqueuePurgeTestOnBoot(db, new Date("2026-08-22T12:00:00.000Z"));
      expect(await db.select().from(jobOutbox).where(eq(jobOutbox.kind, "maintenance.purge_test"))).toHaveLength(1);
    }
  });
});
