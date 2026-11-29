import { describe, expect, it, vi } from "vitest";

// The writes take the database as an argument; the module only names the table, so nothing here needs one.
vi.mock("@/db/schema", () => ({ auditLog: { id: "id", actorIdentityId: "actor_identity_id", action: "action", entityId: "entity_id", after: "after" } }));

import { askedEntryId, endedEntry, endedEntryId, logEnded } from "./log";

const asked = { actorIdentityId: "idn_owner", action: "server.setting_save_requested", entityId: "fennec", after: { product: "fennec", key: "PHONE_REGION", value: "set" } };

/** A stand-in for the two things `logEnded` does: read the asking by its id, insert the ending unless it is there. */
function fakeDb(rows: Map<string, Record<string, unknown>>, find: string) {
  return {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => (rows.has(find) ? [rows.get(find)] : []) }) }) }),
    insert: () => ({ values: (row: { id: string }) => ({ onConflictDoNothing: async () => { if (!rows.has(row.id)) rows.set(row.id, row); } }) }),
  } as never;
}

describe("a server action in the activity log", () => {
  it("writes how a job ended under the finished or failed key, with the reason and never a secret", () => {
    expect(endedEntry("4f3a9c", asked, "failed", "A value and --stdin cannot be given together.")).toEqual({
      id: "aud_job_4f3a9c_end", actorIdentityId: "idn_owner", action: "server.setting_save_failed", entityId: "fennec",
      after: { product: "fennec", key: "PHONE_REGION", value: "set", reason: "A value and --stdin cannot be given together." },
    });
    expect(endedEntry("4f3a9c", asked, "done", null)).toMatchObject({ action: "server.setting_save_finished", after: { product: "fennec", key: "PHONE_REGION", value: "set" } });
    expect(endedEntry("4f3a9c", asked, "failed", null)!.after).toMatchObject({ reason: "The server did not say why." });
    // An asking that was not this console's has no ending to write.
    expect(endedEntry("4f3a9c", { ...asked, action: "grant.created" }, "done", null)).toBeNull();
  });

  it("writes the ending once, however many times the job is asked about", async () => {
    const rows = new Map<string, Record<string, unknown>>([[askedEntryId("4f3a9c"), asked]]);
    const db = fakeDb(rows, askedEntryId("4f3a9c"));
    await logEnded(db, "4f3a9c", "failed", "The bucket did not answer.");
    await logEnded(db, "4f3a9c", "failed", "A second poll, with other words.");
    await logEnded(db, "4f3a9c", "done", null);
    expect([...rows.keys()]).toEqual([askedEntryId("4f3a9c"), endedEntryId("4f3a9c")]);
    expect(rows.get(endedEntryId("4f3a9c"))).toMatchObject({ action: "server.setting_save_failed", entityType: "server", after: { reason: "The bucket did not answer." } });
  });

  it("leaves a job alone that nobody asked for from this console", async () => {
    const rows = new Map<string, Record<string, unknown>>();
    await logEnded(fakeDb(rows, askedEntryId("fromthecli")), "fromthecli", "done", null);
    expect(rows.size).toBe(0);
  });
});
