import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ActivityPage } from "@codefox/shared/contracts/activity.ts";

/**
 * Every product's activity in Admin, against real Postgres (`src/modules/product-activity/service.ts`):
 *
 * 1. **A page read twice is stored once.** `(app, entry_id)` is a unique index, and the position moves in the
 *    same transaction as the rows, so a look that died after its insert repeats the page and changes nothing.
 * 2. **A look that fails keeps its place** and says why, beside the position.
 * 3. **The Activity log is one list.** Admin's own rows and a product's interleave by time, a page at a time,
 *    and a filter to one app shows that app alone.
 *
 * Uses `pulse` as the product: a real app id that nothing here deploys. Requires migrations applied to
 * TEST_DATABASE_URL.
 */
describe("product activity", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let service: typeof import("@/modules/product-activity/service");
  const app = "pulse" as never;

  const entry = (n: number) => ({
    id: `test_evt_${n}`,
    // A minute apart, far in the future, so these lead the log whatever else the database holds.
    at: new Date(Date.UTC(2099, 0, 1, 0, n)).toISOString(),
    action: "lead.stage_changed",
    actor: { kind: "person" as const, ref: `usr_${n}` },
    subject: { type: "lead", id: `lead_${n}` },
  });
  const page = (from: number, count: number, next: string | null): ActivityPage => ({ v: 1, app: "pulse", entries: Array.from({ length: count }, (_, i) => entry(from + i)), next });

  async function purge() {
    await db.delete(schema.productActivity).where(eq(schema.productActivity.app, app));
    await db.delete(schema.productActivityCursor).where(eq(schema.productActivityCursor.app, app));
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    service = await import("@/modules/product-activity/service");
    await purge();
  });

  afterAll(async () => {
    await purge();
    await sql.end();
  });

  it("keeps what it reads once, moves its position with the rows, and keeps its place when a look fails", async () => {
    const asked: (string | null)[] = [];
    const answers: Record<string, ActivityPage> = { start: page(1, 3, "pos_3"), pos_3: page(4, 2, "pos_5"), pos_5: page(6, 0, null) };
    const fetcher = async (_app: unknown, _origin: string, _secret: string, after: string | null) => {
      asked.push(after);
      return answers[after ?? "start"]!;
    };

    const first = await service.readProductActivityFrom(db, app, { origin: "https://pulse.test", secret: "s" }, fetcher as never);
    expect(first).toEqual({ app, stored: 3 });
    // A short page ends a look, so the second look starts where the first ended.
    const second = await service.readProductActivityFrom(db, app, { origin: "https://pulse.test", secret: "s" }, fetcher as never);
    expect(second).toEqual({ app, stored: 2 });
    expect(asked).toEqual([null, "pos_3"]);

    // The same page again, as after a crash between the insert and the answer: nothing new.
    await db.update(schema.productActivityCursor).set({ position: "pos_3" }).where(eq(schema.productActivityCursor.app, app));
    expect(await service.readProductActivityFrom(db, app, { origin: "https://pulse.test", secret: "s" }, fetcher as never)).toEqual({ app, stored: 0 });

    const failing = async () => { throw new Error("the product answered 502"); };
    const failed = await service.readProductActivityFrom(db, app, { origin: "https://pulse.test", secret: "s" }, failing as never);
    expect(failed).toEqual({ app, error: "the product answered 502" });
    const [held] = await db.select().from(schema.productActivityCursor).where(eq(schema.productActivityCursor.app, app));
    expect(held).toMatchObject({ position: "pos_5", lastError: "the product answered 502" });
  });

  it("shows a product's rows in the one log, newest first, and alone under its filter", async () => {
    const all = await service.pageActivityLog(db, {});
    // Dated 2099, the five test rows lead the whole log.
    expect(all.rows.slice(0, 5).map((row) => [row.app, row.subjectId])).toEqual([5, 4, 3, 2, 1].map((n) => ["pulse", `lead_${n}`]));
    expect(all.rows[0]).toMatchObject({ action: "lead.stage_changed", actorKind: "person", actorRef: "usr_5", actorEmail: null });

    const only = await service.pageActivityLog(db, {}, app);
    expect(only.total).toBe(5);
    expect(only.rows.every((row) => row.app === "pulse")).toBe(true);

    const admin = await service.pageActivityLog(db, {}, "management");
    expect(admin.rows.every((row) => row.app === "management")).toBe(true);
    expect(all.total).toBeGreaterThanOrEqual(only.total + admin.total);
  });
});
