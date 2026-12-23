import { afterAll, beforeAll, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { monthSpans } from "@codefox/shared/contracts/month.ts";
import { newId } from "@/common/ids";

/** Another file's deals may be there, so each figure is read before and after. */
let db: typeof import("@/db/client").db;
let sql: typeof import("@/db/client").sql;
let s: typeof import("@/db/schema");
let dealsMonth: typeof import("@/modules/reporting/month").dealsMonth;
// A month no other test's deal is won in.
const spans = monthSpans(new Date("2019-12-23T09:00:00Z"));
const made: string[] = [];
let place: { pipelineId: string; stageId: string; contactId: string };

const deal = async (over: Partial<typeof import("@/db/schema").deals.$inferInsert>) => {
  const id = newId("deal");
  await db.insert(s.deals).values({ id, title: "Fleet", currency: "USD", valueCentimes: 100_000n, ...place, ...over });
  made.push(id);
};
const won = (at: string, over: Partial<typeof import("@/db/schema").deals.$inferInsert> = {}) => deal({ status: "won", wonAt: new Date(at), ...over });

beforeAll(async () => {
  ({ db, sql } = await import("@/db/client"));
  s = await import("@/db/schema");
  ({ dealsMonth } = await import("@/modules/reporting/month"));
  const [brand, pipelineId, stageId, contactId] = [newId("brand"), newId("pipeline"), newId("stage"), newId("contact")];
  await db.insert(s.brands).values({ id: brand, name: "Month", slug: brand.toLowerCase() });
  await db.insert(s.pipelines).values({ id: pipelineId, brandId: brand, name: "Month", slug: pipelineId.toLowerCase() });
  await db.insert(s.pipelineStages).values({ id: stageId, pipelineId, name: "New", slug: "new", position: 0 });
  await db.insert(s.contacts).values({ id: contactId, firstName: "Mona" });
  place = { pipelineId, stageId, contactId };
});
afterAll(async () => {
  await db.delete(s.deals).where(inArray(s.deals.id, made));
  await sql.end();
});

it("counts the month to date, the same stretch of last month and all of it, a sum per currency, tests aside", async () => {
  await won("2019-12-01T00:00:00Z");
  await won("2019-12-20T00:00:00Z", { valueCentimes: 50_000n });
  await won("2019-12-20T00:00:00Z", { currency: "EUR", valueCentimes: 70_000n });
  await won("2019-12-20T00:00:00Z", { currency: "GBP", valueCentimes: null });
  await won("2019-12-20T00:00:00Z", { isTest: true });
  await won("2019-11-10T00:00:00Z");
  await won("2019-11-28T00:00:00Z", { valueCentimes: 30_000n });
  await won("2019-10-31T23:59:59Z");
  await deal({ status: "lost", wonAt: null });
  // Later months are in a real read's future, so only the bounds that matter are checked: nothing after
  // `spans` is in this database's 2019.
  const { deals_won } = await dealsMonth(db, spans);
  expect(deals_won!.last).toEqual({ sameDay: { count: 1, worth: [{ currency: "USD", value: 100_000 }] }, whole: { count: 2, worth: [{ currency: "USD", value: 130_000 }] } });
  const now = deals_won!.now;
  const others = (await dealsMonth(db, monthSpans(new Date("2020-01-15T00:00:00Z")))).deals_won!.now;
  expect(now.count - others.count).toBe(4);
  const value = (tally: typeof now, currency: string) => tally.worth?.find((one) => one.currency === currency)?.value ?? 0;
  expect(value(now, "USD") - value(others, "USD")).toBe(150_000);
  expect(value(now, "EUR") - value(others, "EUR")).toBe(70_000);
});

it("counts what is open now, whatever its age, and nothing closed", async () => {
  const before = (await dealsMonth(db, spans)).pipeline_open!.now.count;
  await deal({ status: "open" });
  await deal({ status: "open", isTest: true });
  await deal({ status: "lost" });
  expect((await dealsMonth(db, spans)).pipeline_open!.now.count - before).toBe(1);
});
