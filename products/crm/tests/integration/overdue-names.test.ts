import { eq, sql as raw } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/** What an overdue task's notice says: whom it is for, as several overdue at once otherwise read the same. */
describe("an overdue task's notice", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let scan: typeof import("@/modules/tasks/service").scanOverdueTasks;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ scanOverdueTasks: scan } = await import("@/modules/tasks/service"));
  });
  afterAll(async () => { await sql.end(); });

  const says = async (taskId: string) => {
    const rows = await db.execute(raw`SELECT payload->>'taskTitle' AS title FROM job_outbox WHERE payload->>'taskId' = ${taskId}`);
    return [...rows].map((row) => (row as { title: string }).title);
  };

  it("names the contact, and is the task's own words where there is nobody", async () => {
    const contact = newId("con");
    await db.insert(schema.contacts).values({ id: contact, firstName: "Vera", lastName: "Tennant" });
    const dueAt = new Date(Date.now() - 3_600_000);
    const [named, bare] = [newId("tsk"), newId("tsk")];
    await db.insert(schema.tasks).values([
      { id: named, title: "First response", contactId: contact, dueAt },
      { id: bare, title: "Order stands", dueAt },
    ]);
    await scan(db);
    expect(await says(named)).toEqual(["Vera Tennant: First response"]);
    expect(await says(bare)).toEqual(["Order stands"]);
    // Told once.
    await scan(db);
    expect(await says(named)).toHaveLength(1);
    await db.delete(schema.tasks).where(eq(schema.tasks.id, named));
  });
});
