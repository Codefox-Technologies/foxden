import { drizzle } from "drizzle-orm/postgres-js";
import { describe, expect, it } from "vitest";
import type { DbOrTx } from "@/db/client";
import { listCompanies, listCompanyPickerOptions } from "@/modules/companies/repository";
import { listContacts } from "@/modules/contacts/repository";
import { listLeads } from "@/modules/leads/repository";
import { listPartnerLeads } from "@/modules/partner-leads/repository";
import { listPartnerPayouts, listPartners } from "@/modules/partners/repository";
import { recentCalls, recentMeetings } from "@/modules/reporting/service";
import { listOpenTasks } from "@/modules/tasks/service";
import { resolveSort } from "./sort";

const ALLOWED = ["name", "company", "createdAt"] as const;
const FALLBACK = { key: "createdAt", dir: "desc" } as const;

describe("resolveSort", () => {
  it("maps a whitelisted key + direction through unchanged", () => {
    expect(resolveSort(ALLOWED, { sort: "company", dir: "asc" }, FALLBACK)).toEqual({
      key: "company",
      dir: "asc",
    });
  });

  it("falls back to the default key when the key is not whitelisted", () => {
    expect(resolveSort(ALLOWED, { sort: "password", dir: "asc" }, FALLBACK)).toEqual({
      key: "createdAt",
      dir: "asc",
    });
  });

  it("falls back to the default direction when dir is missing or invalid", () => {
    expect(resolveSort(ALLOWED, { sort: "name" }, FALLBACK).dir).toBe("desc");
    expect(resolveSort(ALLOWED, { sort: "name", dir: "sideways" }, FALLBACK).dir).toBe("desc");
  });

  it("falls back entirely when nothing is provided", () => {
    expect(resolveSort(ALLOWED, {}, FALLBACK)).toEqual(FALLBACK);
  });
});

/**
 * A db whose client records the statement and answers with no rows, so a
 * repository's real query can be rendered without Postgres. The ORDER BY is a
 * property of the SQL and of nothing these functions return, so this is the
 * only place it can be asserted short of an integration test.
 */
function capturingDb() {
  const queries: string[] = [];
  const client = {
    options: { parsers: {}, serializers: {} },
    unsafe(query: string) {
      queries.push(query);
      return Object.assign(Promise.resolve([]), { values: () => Promise.resolve([]) });
    },
  };
  return { db: drizzle({ client } as never) as unknown as DbOrTx, queries };
}

const WINDOW = { from: new Date("2026-01-01"), to: new Date("2026-02-01") };

/** Every list that pages, with the unique column its ORDER BY has to end on. */
const PAGED_LISTS: Array<[string, (db: DbOrTx) => Promise<unknown>, string]> = [
  ["leads", (db) => listLeads(db, { sort: "status", dir: "asc" }), '"leads"."id" desc'],
  // The one sort key that is a SQL expression, not a column — and one holding a
  // comma of its own, which the ORDER BY it is spliced into has to survive.
  [
    "leads by last contacted",
    (db) => listLeads(db, { sort: "lastContacted", dir: "desc" }),
    '"leads"."id" desc',
  ],
  ["contacts", (db) => listContacts(db, { sort: "company", dir: "asc" }), '"contacts"."id" desc'],
  ["companies", (db) => listCompanies(db, { sort: "name", dir: "asc" }), '"companies"."id" desc'],
  ["company picker", (db) => listCompanyPickerOptions(db, {}), '"companies"."id" desc'],
  ["partners", (db) => listPartners(db, {}), '"partners"."id" desc'],
  ["partner leads", (db) => listPartnerLeads(db, {}), '"partner_leads"."id" desc'],
  ["partner payouts", (db) => listPartnerPayouts(db, {}), '"partner_payouts"."id" desc'],
  ["open tasks", (db) => listOpenTasks(db, {}), '"tasks"."id" desc'],
  // Hand-written SQL rather than a query builder, so it renders its own casing.
  ["recent calls", (db) => recentCalls(db, WINDOW), "c.id desc"],
  // Pages in JS over a capped scan, so the SCAN is what has to be totally
  // ordered — a tie at the cap changes which rows exist to be sliced.
  ["recent meetings", (db) => recentMeetings(db, WINDOW), '"webhook_deliveries"."id" desc'],
];

describe("paged lists order by a total order", () => {
  it.each(PAGED_LISTS)("%s ends its ORDER BY on a unique column", async (_name, run, tiebreak) => {
    const { db, queries } = capturingDb();
    await run(db);

    const rowQuery = queries.find((q) => /\border by /i.test(q)) ?? "";
    // Greedy prefix: a query may ORDER BY inside a subquery, and it is the
    // OUTERMOST one — the one LIMIT/OFFSET slices — that has to be total.
    const orderBy = (/.*\border by (.+?)(?:\s+limit\s|\s+offset\s)/is.exec(rowQuery)?.[1] ?? "")
      .trim()
      .toLowerCase();
    // Last, not merely present: a unique column anywhere earlier IS the sort,
    // and leaves every row tying on the columns after it free to move pages.
    expect(orderBy.slice(-tiebreak.length)).toBe(tiebreak);
  });
});
