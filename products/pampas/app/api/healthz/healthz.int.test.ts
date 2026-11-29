import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { files, jobOutbox, responses } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { newId } from "@/lib/ids";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { INSTANCE_DRAFTS_TOTAL_BYTES } from "@/lib/uploads/quotas";
import { resetDb } from "@/lib/test/db";
import { GET } from "./route";

// Regression guard: the healthz "jobs" (queue-depth) metric must count only
// jobs DUE NOW (run_at <= now), not jobs scheduled for the future. The
// maintenance.purge_test job self-reschedules a successor at run_at = now+24h,
// so counting future-scheduled pending jobs would make "jobs" never reach 0 —
// which broke the clean-machine smoke's drain-to-zero wait.
describe("GET /api/healthz — queue depth", () => {
  afterAll(async () => {
    await db.delete(jobOutbox);
  });

  it("counts due-now pending jobs but excludes future-scheduled ones", async () => {
    await db.delete(jobOutbox);
    const dayMs = 24 * 60 * 60 * 1_000;
    // one due now, two scheduled ahead (the self-rescheduling maintenance successors)
    await enqueueJob(db, "delivery.run", { note: "due" }, { runAt: new Date() });
    await enqueueJob(db, "maintenance.purge_test", {}, { runAt: new Date(Date.now() + dayMs) });
    await enqueueJob(db, "maintenance.retention", {}, { runAt: new Date(Date.now() + 3_600_000) });

    const body = await (await GET()).json();
    expect(body.ok).toBe(true);
    expect(body.version).toBeNull(); // GIT_SHA unset outside a stamped image build
    // The build stamp rides beside it (null on an unstamped build): the keys are the contract.
    expect(body).toMatchObject({ build: null, release: null, builtAt: null });
    expect(body.jobs).toBe(1); // only the due job — the +24h one is not queue backlog
    expect(body.jobsDead).toBe(0);
    // Whether anyone has set this instance up is not the public's to know: a claimable first boot was a scanner's signal.
    expect(body).not.toHaveProperty("setupPending");
  });

  it("reports jobs:0 when only future-scheduled jobs remain", async () => {
    await db.delete(jobOutbox);
    await enqueueJob(db, "maintenance.purge_test", {}, { runAt: new Date(Date.now() + 60_000) });
    await enqueueJob(db, "maintenance.retention", {}, { runAt: new Date(Date.now() + 60_000) });
    const body = await (await GET()).json();
    expect(body.jobs).toBe(0);
  });
});

// §10: healthz reports the instance-wide unsubmitted-upload usage so an
// operator sees the drafts quota filling before uploads start bouncing.
describe("GET /api/healthz — uploads quota", () => {
  beforeEach(resetDb);

  const INT_MAX = 2_147_483_647; // files.size is int4 — build the total from INT_MAX rows

  it("reports draft bytes against the instance ceiling and flips warn at exactly 80%", async () => {
    let body = await (await GET()).json();
    expect(body.uploads).toEqual({ draftBytes: 0, limit: INSTANCE_DRAFTS_TOTAL_BYTES, warn: false });

    const { formId } = await importDefinition({
      schemaVersion: 1,
      pages: [{ id: "p1" }],
      fields: [{ id: "att", key: "att", type: "file_upload", label: "Att", pageId: "p1", validation: {} }],
      screens: { thankYou: { title: "Thanks" } },
    } as never, { key: "hquota", name: "Quota", dev: true });
    const { versionId } = await publishForm(formId, { type: "system" }, { retention: { responseDays: null } });
    const responseId = newId("rsp");
    await db.insert(responses).values({ id: responseId, formId, versionId, resumeTokenHash: `hash-${responseId}` });

    // 8 x INT_MAX = 17_179_869_176 — eight bytes UNDER the 80% line of 20 GiB
    for (let i = 0; i < 8; i++) {
      const id = newId("fil");
      await db.insert(files).values({ id, responseId, fieldId: "att", storageKey: `files/${responseId}/${id}`, name: "big.bin", size: INT_MAX, declaredMime: "application/octet-stream" });
    }
    body = await (await GET()).json();
    expect(body.uploads).toEqual({ draftBytes: 8 * INT_MAX, limit: INSTANCE_DRAFTS_TOTAL_BYTES, warn: false });

    // +8 bytes lands exactly ON the 80% line — warn is >= threshold
    const id = newId("fil");
    await db.insert(files).values({ id, responseId, fieldId: "att", storageKey: `files/${responseId}/${id}`, name: "tip.bin", size: 8, declaredMime: "application/octet-stream" });
    body = await (await GET()).json();
    expect(body.uploads).toEqual({ draftBytes: INSTANCE_DRAFTS_TOTAL_BYTES * 0.8, limit: INSTANCE_DRAFTS_TOTAL_BYTES, warn: true });
  });
});
