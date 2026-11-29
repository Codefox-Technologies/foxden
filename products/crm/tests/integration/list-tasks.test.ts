import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

// R3: the task read path (MCP list_tasks). Covers the service filter logic on a
// fresh migrated PG17 — status, overdue, and subject/owner scoping. Every task
// here is owned by one per-run-unique owner, so filtering by ownerId isolates
// this file's rows from the shared test DB.
describe("listTasks (R3 task read path)", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let svc: typeof import("@/modules/tasks/service");
  // The MCP runtime pulls in most of the app, which can take longer than a
  // test's own timeout on a loaded machine; it loads once, here.
  let runtime: typeof import("@/mcp/runtime");
  let ownerId: string;
  let contactId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    svc = await import("@/modules/tasks/service");
    runtime = await import("@/mcp/runtime");

    ownerId = newId("usr");
    await db.insert((await import("@/db/schema")).users).values({
      id: ownerId,
      email: `${ownerId}@test.local`,
      name: "Task Reader",
      role: "member",
    });

    const { createOrMergeContact } = await import("@/modules/contacts/service");
    const seeded = await db.transaction((tx) =>
      createOrMergeContact(tx, {
        firstName: "Reader",
        lastName: newId("x").slice(-5),
        companyName: `Reader Co ${newId("x").slice(-5)}`,
        preferredLanguage: "en",
        source: "manual",
      }),
    );
    contactId = seeded.contactId!;

    const hoursFromNow = (h: number) => new Date(Date.now() + h * 60 * 60_000);
    // future open, overdue open, done.
    await db.transaction(async (tx) => {
      await svc.createTask(tx, { title: "future", contactId, ownerId, dueAt: hoursFromNow(48) });
      await svc.createTask(tx, { title: "overdue", contactId, ownerId, dueAt: hoursFromNow(-48) });
      const doneId = await svc.createTask(tx, {
        title: "done",
        contactId,
        ownerId,
        dueAt: hoursFromNow(-1),
      });
      await svc.completeTask(tx, doneId, ownerId);
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("filters by status open/done and scopes by owner, with real dueAt", async () => {
    const open = await svc.listTasks(db, { ownerId, status: "open" });
    expect(open.map((t) => t.title).sort()).toEqual(["future", "overdue"]);
    expect(open.every((t) => t.status === "open")).toBe(true);
    expect(open.every((t) => t.dueAt instanceof Date)).toBe(true);

    const done = await svc.listTasks(db, { ownerId, status: "done" });
    expect(done.map((t) => t.title)).toEqual(["done"]);
    expect(done[0]?.status).toBe("done");
  });

  it("overdue returns only open tasks past due", async () => {
    const overdue = await svc.listTasks(db, { ownerId, overdue: true });
    expect(overdue.map((t) => t.title)).toEqual(["overdue"]);
  });

  it("filters by contactId", async () => {
    const forContact = await svc.listTasks(db, { ownerId, contactId });
    expect(forContact).toHaveLength(3); // future + overdue + done
    expect(forContact.every((t) => t.contactId === contactId)).toBe(true);
  });

  // The tool always advertised `kind`, and the service always honoured it; the
  // MCP binding between them dropped it, so an agent asking for the call tasks
  // got every task back and read them all as calls.
  it("filters by kind over the MCP runtime", async () => {
    const { crm } = runtime;
    const caller = newId("usr");
    await db.insert((await import("@/db/schema")).users).values({
      id: caller,
      email: `${caller}@test.local`,
      name: "Kind Reader",
      role: "member",
    });
    await db.transaction(async (tx) => {
      await svc.createTask(tx, { title: "ring them", ownerId: caller, kind: "call", dueAt: null });
      await svc.createTask(tx, { title: "write to them", ownerId: caller, kind: "email", dueAt: null });
    });
    const calls = (await crm.listTasks({ ownerId: caller, kind: "call" })) as Array<{ title: string }>;
    expect(calls.map((t) => t.title)).toEqual(["ring them"]);
    const emails = (await crm.listTasks({ ownerId: caller, kind: "email" })) as Array<{ title: string }>;
    expect(emails.map((t) => t.title)).toEqual(["write to them"]);
  });

  // An agent says "Friday" as a date and "9am" without a zone. Both are the
  // business clock's, as on the task form: new Date() read them as UTC.
  it("reads create_task and list_tasks dates on the business clock", async () => {
    const { buildWriteLayer, crm } = runtime;
    const { businessWallClock } = await import("@/common/business-days");
    const { businessHours } = await import("@/config/env");
    const agent = newId("usr");
    await db.insert((await import("@/db/schema")).users).values({
      id: agent,
      email: `${agent}@test.local`,
      name: "Agent Reader",
      role: "member",
    });
    const write = buildWriteLayer({ userId: agent, role: "member" });
    await write.createTask({ title: "on friday", dueAt: "2026-10-02" });
    await write.createTask({ title: "at nine", dueAt: "2026-10-02T09:00" });
    await expect(write.createTask({ title: "someday", dueAt: "next week" })).rejects.toThrow("is not a date");

    const due = (await crm.listTasks({ ownerId: agent })) as Array<{ title: string; dueAt: string | null }>;
    const at = (title: string) => new Date(String(due.find((t) => t.title === title)?.dueAt)).toISOString();
    expect(at("on friday")).toBe(businessWallClock("2026-10-02", businessHours().end).toISOString());
    expect(at("at nine")).toBe(businessWallClock("2026-10-02", "09:00").toISOString());

    // A bare date as the upper bound covers the whole of that business day.
    const byFriday = (await crm.listTasks({ ownerId: agent, dueBefore: "2026-10-02" })) as unknown[];
    expect(byFriday).toHaveLength(2);
  });

  it("tolerates a malformed due-date filter over the MCP runtime (no crash)", async () => {
    // A bad dueBefore/dueAfter string must be dropped, not passed to drizzle as
    // an Invalid Date (which would throw and fail the whole tool call).
    const { crm } = runtime;
    const rows = (await crm.listTasks({
      ownerId,
      status: "open",
      dueBefore: "not-a-date",
    })) as unknown[];
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBeGreaterThanOrEqual(2); // filter ignored, open tasks still returned
  });
});
