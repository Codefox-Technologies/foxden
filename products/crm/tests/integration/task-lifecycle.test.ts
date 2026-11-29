import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * The task-list reads and the completion write, on a real migrated PG17. The
 * completion case needs the actual `activities.contact_id` foreign key to fail
 * the way it failed in production, so it is not provable against a fake.
 */
describe("task lifecycle", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let svc: typeof import("@/modules/tasks/service");
  let schema: typeof import("@/db/schema");
  let ownerId: string;
  let partnerId: string;
  let contactId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    svc = await import("@/modules/tasks/service");
    schema = await import("@/db/schema");

    ownerId = newId("usr");
    await db.insert(schema.users).values({
      id: ownerId,
      email: `${ownerId}@test.local`,
      name: "Lifecycle Owner",
      role: "member",
    });

    const { createOrMergeContact } = await import("@/modules/contacts/service");
    const seeded = await db.transaction((tx) =>
      createOrMergeContact(tx, {
        firstName: "Partner",
        lastName: newId("x").slice(-5),
        companyName: `Partner Co ${newId("x").slice(-5)}`,
        preferredLanguage: "en",
        source: "manual",
      }),
    );
    contactId = seeded.contactId!;

    const brandId = newId("br");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Lifecycle Brand" });
    partnerId = newId("prt");
    await db.insert(schema.partners).values({
      id: partnerId,
      brandId,
      name: `Lifecycle Partner ${newId("x").slice(-5)}`,
      contactId,
      status: "active",
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  // The partner task carries `partnerId` alone. `subject_type` has no `partner`
  // member, so the old code called it a contact and used the task's own id as
  // the subject — which landed in `activities.contact_id`, a foreign key into
  // `contacts`. The 23503 rolled back the `completed_at` write in the same
  // transaction, so the checkbox appeared to do nothing.
  it("completes a partner-only task instead of violating the activity FK", async () => {
    const { eq } = await import("drizzle-orm");
    const taskId = await db.transaction((tx) =>
      svc.createTask(tx, {
        title: "Chase the partner agreement",
        partnerId,
        ownerId,
        dueAt: new Date(Date.now() + 3_600_000),
      }),
    );

    await db.transaction((tx) => svc.completeTask(tx, taskId, ownerId));

    const [row] = await db
      .select({ completedAt: schema.tasks.completedAt })
      .from(schema.tasks)
      .where(eq(schema.tasks.id, taskId));
    expect(row?.completedAt).toBeInstanceOf(Date);

    // Nothing addressable to write a timeline entry against, so none was written.
    const acts = await db
      .select({ id: schema.activities.id })
      .from(schema.activities)
      .where(eq(schema.activities.subjectId, taskId));
    expect(acts).toEqual([]);
  });

  // One check for a new task's owner and a reassigned one (create_task and update_task).
  it("activeOwnerName names an active user and refuses an unknown or disabled one", async () => {
    expect(await svc.activeOwnerName(db, ownerId)).toBe("Lifecycle Owner");
    expect(await svc.activeOwnerName(db, newId("usr"))).toBeNull();
    const gone = newId("usr");
    await db.insert(schema.users).values({ id: gone, email: `${gone}@test.local`, name: "Gone", role: "member", disabledAt: new Date() });
    expect(await svc.activeOwnerName(db, gone)).toBeNull();
  });

  it("still writes the timeline entry for a contact task", async () => {
    const { and, eq } = await import("drizzle-orm");
    const taskId = await db.transaction((tx) =>
      svc.createTask(tx, { title: "Call them back", contactId, ownerId }),
    );
    await db.transaction((tx) => svc.completeTask(tx, taskId, ownerId));

    const acts = await db
      .select({ id: schema.activities.id })
      .from(schema.activities)
      .where(
        and(eq(schema.activities.contactId, contactId), eq(schema.activities.kind, "task_done")),
      );
    expect(acts.length).toBeGreaterThan(0);
  });

  // My Week's tile counts "mine or nobody's"; the list under it has to agree.
  it("includeUnassigned widens the owner filter to unowned tasks", async () => {
    const mine = `Mine ${newId("x").slice(-5)}`;
    const nobodys = `Nobody's ${newId("x").slice(-5)}`;
    await db.transaction(async (tx) => {
      await svc.createTask(tx, { title: mine, contactId, ownerId, dueAt: new Date() });
      await svc.createTask(tx, { title: nobodys, contactId, ownerId: null, dueAt: new Date() });
    });

    const strict = await svc.listOpenTasks(db, { ownerId });
    expect(strict.rows.map((t) => t.title)).toContain(mine);
    expect(strict.rows.map((t) => t.title)).not.toContain(nobodys);

    const widened = await svc.listOpenTasks(db, { ownerId, includeUnassigned: true });
    expect(widened.rows.map((t) => t.title)).toEqual(expect.arrayContaining([mine, nobodys]));
  });

  // /tasks pages with limit+offset, and its header reads `total` — not
  // `rows.length`, which is the capped page and would under-report the bucket.
  it("pages with limit/offset and reports the true total", async () => {
    // Its own owner, and five tasks sharing ONE due date on purpose: `due_at` is
    // not unique (`firstResponseDueAt` snaps a whole day's SLA tasks to the same
    // instant), so this is the case where a partial ORDER BY lets a row show up
    // on both pages. The disjointness assertion below is the regression test.
    const pagerOwner = newId("usr");
    await db.insert(schema.users).values({
      id: pagerOwner,
      email: `${pagerOwner}@test.local`,
      name: "Pager Owner",
      role: "member",
    });
    const sharedDueAt = new Date(Date.now() + 3_600_000);
    await db.transaction(async (tx) => {
      for (let i = 0; i < 5; i += 1) {
        await svc.createTask(tx, {
          title: `Paged ${i}`,
          contactId,
          ownerId: pagerOwner,
          dueAt: sharedDueAt,
        });
      }
    });

    const page1 = await svc.listOpenTasks(db, { ownerId: pagerOwner, limit: 2, offset: 0 });
    const page2 = await svc.listOpenTasks(db, { ownerId: pagerOwner, limit: 2, offset: 2 });

    expect(page1.rows).toHaveLength(2);
    expect(page1.total).toBeGreaterThan(page1.rows.length);
    expect(page1.total).toBe(page2.total);
    // Disjoint pages of one ordering.
    const ids = new Set(page1.rows.map((t) => t.id));
    for (const t of page2.rows) expect(ids.has(t.id)).toBe(false);
  });
});
