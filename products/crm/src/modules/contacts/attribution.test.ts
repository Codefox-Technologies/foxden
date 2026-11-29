import { beforeEach, describe, expect, it, vi } from "vitest";

// updateContact's retro-attribution hook: filling a previously-blank phone/email
// on an existing contact must relink prior orphan calls (kept with contact_id
// NULL until we knew them) and enqueue a Gmail backfill — the same contract
// createOrMergeContact carries. It is OPT-IN (so bulk enrich can't storm the
// worker) and only fires for a field that was actually blank before, so ordinary
// edits are a no-op. Regression guard for the silent-history-loss bug where a
// Lusha fill-blanks / inline phone edit went through updateContact without it.

vi.mock("@/modules/calls/attribution", () => ({ relinkOrphanCalls: vi.fn() }));
vi.mock("@/modules/jobs/service", () => ({ enqueueJob: vi.fn() }));
vi.mock("@/modules/activities/service", () => ({
  recordActivity: vi.fn(),
  trackEvent: vi.fn(),
  writeAudit: vi.fn(),
}));

import { relinkOrphanCalls } from "@/modules/calls/attribution";
import { enqueueJob } from "@/modules/jobs/service";
import { updateContact } from "./service";

// Minimal fake tx: updateContact reads the contact (select→[before]), asks
// whether anyone else holds the new email or mobile (select→[], nobody), then
// writes it (update); writeAudit is mocked, so no real SQL runs.
function fakeTx(before: Record<string, unknown>) {
  let reads = 0;
  return {
    select: () => ({ from: () => ({ where: () => ({ limit: () => Promise.resolve(reads++ === 0 ? [before] : []) }) }) }),
    update: () => ({ set: () => ({ where: () => Promise.resolve(undefined) }) }),
  } as never;
}

const blank = { id: "cnt_1", phone: null, email: null, firstName: "A", lastName: "B" };

describe("updateContact retro-attribution hook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    // The hook only enqueues a Gmail backfill when Google is on, so say so
    // rather than leaning on the schema default — which is now "off", because a
    // deployment that omitted the variable was writing the mock provider's
    // invented correspondence onto real timelines.
    process.env.GOOGLE_PROVIDER = "mock";
  });

  it("relinks orphan calls when a blank phone is filled and attributeHistory is on", async () => {
    await updateContact(fakeTx(blank), "cnt_1", { phone: "+41 76 123 45 67" }, "usr_1", {
      attributeHistory: true,
    });
    expect(relinkOrphanCalls).toHaveBeenCalledTimes(1);
    expect(relinkOrphanCalls).toHaveBeenCalledWith(expect.anything(), "cnt_1", "+41761234567");
  });

  it("does NOT relink when the phone was already set (not a newly-gained number)", async () => {
    await updateContact(
      fakeTx({ ...blank, phone: "+41761111111" }),
      "cnt_1",
      { phone: "+41 76 123 45 67" },
      "usr_1",
      { attributeHistory: true },
    );
    expect(relinkOrphanCalls).not.toHaveBeenCalled();
  });

  it("does NOT relink when attributeHistory is off (default — keeps bulk enrich cheap)", async () => {
    await updateContact(fakeTx(blank), "cnt_1", { phone: "+41 76 123 45 67" }, "usr_1");
    expect(relinkOrphanCalls).not.toHaveBeenCalled();
  });

  it("enqueues a Gmail backfill when a blank email is filled", async () => {
    await updateContact(fakeTx(blank), "cnt_1", { email: "New@Example.com" }, "usr_1", {
      attributeHistory: true,
    });
    expect(enqueueJob).toHaveBeenCalledWith(
      expect.anything(),
      "google.backfill_contact",
      { contactId: "cnt_1" },
      { idempotencyKey: "backfill-contact:cnt_1" },
    );
  });
});
