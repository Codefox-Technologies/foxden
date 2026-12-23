import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { monthSpans } from "@codefox/shared/contracts/month.ts";
import { createDatabase, type Database } from "@/lib/db/client";
import { conversationsMonth } from "@/lib/domain/month";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/** The team's conversations for Admin's Home, over a real database. */
let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  await prepareTestDatabase();
  await resetTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => close());

it("counts what started this month beside last month, and who waits for a person now", async () => {
  const conversation = async (at: string, over: { status?: string; handledBy?: string; waiting?: boolean } = {}) => {
    const contact = randomUUID();
    await db.execute(sql`insert into contacts (id, name) values (${contact}, 'Jane')`);
    await db.execute(sql`
      insert into conversations (id, inbox_id, contact_id, subject, preview, status, handled_by, waiting_since, created_at)
      values (${randomUUID()}, '00000000-0000-4000-8000-000000000001', ${contact}, 'Refund', 'x', ${over.status ?? "waiting"}, ${over.handledBy ?? "people"},
        ${over.waiting === false ? null : at}::timestamptz, ${at}::timestamptz)`);
  };
  const spans = monthSpans(new Date("2026-12-23T09:00:00Z"));
  expect(await conversationsMonth(db, spans)).toEqual({ conversations_opened: { now: { count: 0 }, last: { sameDay: { count: 0 }, whole: { count: 0 } } }, conversations_waiting: { now: { count: 0 } } });
  await conversation("2026-12-01T00:00:00Z");
  await conversation("2026-12-10T00:00:00Z", { handledBy: "agent" });
  await conversation("2026-12-10T00:00:00Z", { waiting: false, status: "open" });
  await conversation("2026-11-30T23:59:59Z", { status: "resolved" });
  await conversation("2026-11-02T00:00:00Z");
  await conversation("2026-10-31T00:00:00Z");
  expect(await conversationsMonth(db, spans)).toEqual({ conversations_opened: { now: { count: 3 }, last: { sameDay: { count: 1 }, whole: { count: 2 } } }, conversations_waiting: { now: { count: 3 } } });
});
