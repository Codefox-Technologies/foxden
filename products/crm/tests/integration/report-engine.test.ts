import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql as dsql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";

/**
 * The report engine on real Postgres: every record type grouped and measured
 * every way the catalogue allows, money kept per currency, periods and weeks on
 * the business clock, and click-through lists that hold exactly the records a
 * number counted.
 *
 * Everything here belongs to three owners and one pipeline made for this file,
 * so the queries that assert exact numbers are scoped to them and read the same
 * whatever other files left behind. The engine runs on its own read-only pool,
 * which cannot see an open transaction's rows, so the fixtures are committed
 * and removed in afterAll.
 */
const savedZone = process.env.BUSINESS_TIMEZONE;
process.env.BUSINESS_TIMEZONE = "Asia/Dubai";

describe("the report engine", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let reportsDb: typeof import("@/db/client").reportsDb;
  let schema: typeof import("@/db/schema");
  let runReport: typeof import("@/modules/reporting/aggregate").runReport;
  let listReportRecords: typeof import("@/modules/reporting/aggregate").listReportRecords;
  let checkReport: typeof import("@/modules/reporting/aggregate").checkReport;
  let listFields: typeof import("@/modules/data-model/service").listFields;
  let defaultPipeline: typeof import("@/modules/pipelines/service").defaultPipeline;
  let getSettings: typeof import("@/modules/settings/registry").getSettings;
  let setSetting: typeof import("@/modules/settings/registry").setSetting;
  let businessWeekStart: typeof import("@/common/business-days").businessWeekStart;
  let businessDateString: typeof import("@/common/business-days").businessDateString;
  let REPORT_OBJECTS: typeof import("@/modules/reporting/report-query").REPORT_OBJECTS;
  let BUCKETS: typeof import("@/modules/reporting/report-query").BUCKETS;

  const brandId = newId("br");
  /** Owners: Rena and Bo hold the leads and deals, Cleo the edge cases. */
  const rena = newId("usr");
  const bo = newId("usr");
  const cleo = newId("usr");
  const pipelineSlug = `report-engine-${Date.now()}`;
  const pipelineId = newId("pip");
  const stage = { q: newId("stg"), p: newId("stg"), w: newId("stg"), l: newId("stg") };
  const made = {
    companies: [] as string[],
    contacts: [] as string[],
    leads: [] as string[],
    deals: [] as string[],
    tasks: [] as string[],
    calls: [] as string[],
    activities: [] as string[],
  };
  /** Lead creation instants, for the weekly check against businessWeekStart. */
  const leadTimes: Array<{ owner: string; at: Date }> = [];

  beforeAll(async () => {
    ({ db, sql, reportsDb } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ runReport, listReportRecords, checkReport } = await import("@/modules/reporting/aggregate"));
    ({ listFields } = await import("@/modules/data-model/service"));
    ({ defaultPipeline } = await import("@/modules/pipelines/service"));
    ({ getSettings, setSetting } = await import("@/modules/settings/registry"));
    ({ businessWeekStart, businessDateString } = await import("@/common/business-days"));
    ({ REPORT_OBJECTS, BUCKETS } = await import("@/modules/reporting/report-query"));

    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Ledger Brand" });
    await db.insert(schema.users).values([
      { id: rena, email: `${rena}@ledger.test`, name: "Rena Ledger", role: "member" },
      { id: bo, email: `${bo}@ledger.test`, name: "Bo Ledger", role: "member" },
      { id: cleo, email: `${cleo}@ledger.test`, name: "Cleo Ledger", role: "member" },
    ]);
    const [one, two] = [newId("cmp"), newId("cmp")];
    made.companies.push(one, two);
    await db.insert(schema.companies).values([
      { id: one, name: "Ledger One", vertical: "Fintech", accountOwnerId: rena },
      { id: two, name: "Ledger Two", accountOwnerId: bo },
    ]);
    const person = async (firstName: string, companyId: string | null = null) => {
      const id = newId("cnt");
      made.contacts.push(id);
      await db.insert(schema.contacts).values({ id, firstName, lastName: "Ledger", companyId });
      return id;
    };

    // Three business weeks of leads, two of them created late on a UTC Sunday
    // that is already Monday in Dubai.
    const lead = async (
      owner: string,
      at: string,
      values: {
        status?: "new" | "contacted" | "discovery_booked" | "converted" | "disqualified";
        leadSource?: string;
        vertical?: string;
        companySize?: string;
      } = {},
    ) => {
      const id = newId("lead");
      made.leads.push(id);
      leadTimes.push({ owner, at: new Date(at) });
      const contactId = await person(`Lead ${made.leads.length}`, one);
      await db.insert(schema.leads).values({
        id,
        contactId,
        companyId: one,
        brandId,
        ownerId: owner,
        createdAt: new Date(at),
        status: values.status ?? "new",
        leadSource: values.leadSource ?? null,
        vertical: values.vertical ?? null,
        companySize: values.companySize ?? null,
        ...(values.status === "disqualified"
          ? { disqualifiedReasonCode: "not_a_fit", disqualifiedAt: new Date("2024-09-17T08:00:00Z") }
          : {}),
      });
    };
    await lead(rena, "2024-09-01T20:30:00Z", { leadSource: "Lusha", vertical: "100% fintech" }); // Mon 00:30
    await lead(rena, "2024-09-04T10:00:00Z", { leadSource: "lusha", vertical: "1000 fintech" });
    await lead(rena, "2024-09-08T21:00:00Z", { status: "contacted", leadSource: "LUSHA " }); // Mon 01:00
    await lead(rena, "2024-09-12T12:00:00Z", { status: "discovery_booked", leadSource: "LinkedIn", companySize: "sme" });
    await lead(rena, "2024-09-15T19:30:00Z", { status: "converted" }); // Sun 23:30
    await lead(bo, "2024-09-16T05:00:00Z", { status: "disqualified" });
    await lead(bo, "2024-09-20T10:00:00Z", { leadSource: "Referral" });
    // Either side of September's two midnights in Dubai.
    await lead(cleo, "2026-08-31T19:30:00Z"); // 23:30
    await lead(cleo, "2026-08-31T20:30:00Z"); // 00:30
    await lead(cleo, "2026-09-30T19:59:00Z"); // 23:59
    await lead(cleo, "2026-09-30T20:00:00Z"); // 00:00

    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineSlug, name: "Ledger Pipeline" });
    await db.insert(schema.pipelineStages).values([
      { id: stage.q, pipelineId, name: "Qualified", slug: "q", position: 0 },
      { id: stage.p, pipelineId, name: "Proposal", slug: "p", position: 1 },
      { id: stage.w, pipelineId, name: "Won", slug: "w", position: 2, isWon: true },
      { id: stage.l, pipelineId, name: "Lost", slug: "l", position: 3, isLost: true },
    ]);
    const buyer = await person("Buyer", one);
    const deal = (
      owner: string,
      stageId: string,
      status: "open" | "won" | "lost",
      valueCentimes: bigint | null,
      more: { currency?: string; wonAt?: Date; lostAt?: Date; pipelineId?: string; companyId?: string } = {},
    ) => {
      const id = newId("dl");
      made.deals.push(id);
      return { id, pipelineId, contactId: buyer, companyId: one, ownerId: owner, stageId, title: `Deal ${made.deals.length}`, status, valueCentimes, createdAt: new Date("2024-03-04T08:00:00Z"), ...more };
    };
    // USD 9,000,000 and AED 11,000,000 in centimes, never 20,000,000 of anything.
    await db.insert(schema.deals).values([
      deal(rena, stage.q, "open", 1_000_000n),
      deal(rena, stage.p, "open", 4_000_000n, { currency: "AED" }),
      deal(bo, stage.p, "open", 2_000_000n, { companyId: two }),
      deal(rena, stage.w, "won", 5_000_000n, { wonAt: new Date("2024-04-10T08:00:00Z") }),
      deal(bo, stage.w, "won", 7_000_000n, { currency: "AED", wonAt: new Date("2024-03-20T08:00:00Z"), companyId: two }),
      deal(bo, stage.l, "lost", 1_000_000n, { lostAt: new Date("2024-05-02T08:00:00Z"), companyId: two }),
      deal(rena, stage.q, "open", null),
    ]);
    // Two of Cleo's in the instance's default pipeline, at its first stage.
    const home = (await defaultPipeline(db))!;
    const [first] = await db
      .select()
      .from(schema.pipelineStages)
      .where(eq(schema.pipelineStages.pipelineId, home.id))
      .orderBy(schema.pipelineStages.position)
      .limit(1);
    await db.insert(schema.deals).values([
      deal(cleo, first!.id, "open", 500_000n, { pipelineId: home.id }),
      deal(cleo, first!.id, "open", 500_000n, { pipelineId: home.id }),
    ]);

    const task = (dueAt: string, more: { completedAt?: Date; kind?: string } = {}) => {
      const id = newId("tsk");
      made.tasks.push(id);
      return { id, title: `Task ${made.tasks.length}`, ownerId: rena, dueAt: new Date(dueAt), contactId: buyer, ...more };
    };
    await db.insert(schema.tasks).values([
      task("2099-01-01T08:00:00Z", { kind: "call" }),
      task("2024-01-01T08:00:00Z", { kind: "email" }),
      task("2024-09-09T08:00:00Z", { completedAt: new Date("2024-09-10T08:00:00Z") }),
    ]);
    const call = (direction: "inbound" | "outbound", startedAt: string, connected: boolean) => {
      const id = newId("call");
      made.calls.push(id);
      return {
        id,
        provider: "manual",
        providerCallId: id,
        direction,
        ownerId: rena,
        contactId: buyer,
        connected,
        outcome: connected ? ("call_connected" as const) : ("no_answer" as const),
        startedAt: new Date(startedAt),
        talkTimeSec: connected ? 120 : 0,
      };
    };
    await db.insert(schema.calls).values([
      call("outbound", "2024-09-03T08:00:00Z", true),
      call("inbound", "2024-09-10T08:00:00Z", false),
    ]);
    const activity = (kind: "note" | "call", occurredAt: string, durationMinutes: number | null) => {
      const id = newId("act");
      made.activities.push(id);
      return {
        id,
        kind,
        subjectType: "contact" as const,
        subjectId: buyer,
        contactId: buyer,
        actorUserId: rena,
        title: `Activity ${made.activities.length}`,
        durationMinutes,
        occurredAt: new Date(occurredAt),
      };
    };
    await db.insert(schema.activities).values([activity("note", "2024-09-03T08:00:00Z", null), activity("call", "2024-09-04T08:00:00Z", 15)]);
  });

  afterAll(async () => {
    await db.delete(schema.activities).where(inArray(schema.activities.id, made.activities));
    await db.delete(schema.calls).where(inArray(schema.calls.id, made.calls));
    await db.delete(schema.tasks).where(inArray(schema.tasks.id, made.tasks));
    await db.delete(schema.leads).where(inArray(schema.leads.id, made.leads));
    await db.delete(schema.deals).where(inArray(schema.deals.id, made.deals));
    await db.delete(schema.contacts).where(inArray(schema.contacts.id, made.contacts));
    await db.delete(schema.companies).where(inArray(schema.companies.id, made.companies));
    await db.delete(schema.pipelineStages).where(eq(schema.pipelineStages.pipelineId, pipelineId));
    await db.delete(schema.pipelines).where(eq(schema.pipelines.id, pipelineId));
    await db.delete(schema.users).where(inArray(schema.users.id, [rena, bo, cleo]));
    await db.delete(schema.brands).where(eq(schema.brands.id, brandId));
    if (savedZone === undefined) delete process.env.BUSINESS_TIMEZONE;
    else process.env.BUSINESS_TIMEZONE = savedZone;
    await reportsDb().$client.end({ timeout: 5 });
    await sql.end({ timeout: 5 });
  });

  const run = (query: Record<string, unknown>, ctx: Parameters<typeof runReport>[2] = {}, on: DbOrTx = db) =>
    runReport(on, query, ctx);
  const metric = async (query: Record<string, unknown>, ctx: Parameters<typeof runReport>[2] = {}) => {
    const result = await run(query, ctx);
    if (result.kind !== "metric") throw new Error(`expected a metric, got ${result.kind}`);
    return result;
  };
  const groups = async (query: Record<string, unknown>, ctx: Parameters<typeof runReport>[2] = {}) => {
    const result = await run(query, ctx);
    if (result.kind !== "groups") throw new Error(`expected groups, got ${result.kind}`);
    return result;
  };
  const series = async (query: Record<string, unknown>, on: DbOrTx = db) => {
    const result = await run(query, {}, on);
    if (result.kind !== "series") throw new Error(`expected a series, got ${result.kind}`);
    return result;
  };
  const refusal = async (query: Record<string, unknown>, ctx: Parameters<typeof runReport>[2] = {}) => {
    const err = await run(query, ctx).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((err as Error | undefined)?.constructor.name).toBe("ReportError");
    return err as Error & { unavailable?: string };
  };

  it("runs every record type by every field and bucket it offers, with every measure", async () => {
    let runs = 0;
    for (const object of REPORT_OBJECTS) {
      const [listed] = await listFields(db, { object });
      const fields = listed!.fields;
      const groupings: Array<Record<string, unknown> | undefined> = [
        undefined,
        ...fields.filter((f) => f.report?.group).map((f) => ({ field: f.key })),
        ...fields.filter((f) => f.report?.date).flatMap((f) => BUCKETS.map((bucket) => ({ field: f.key, bucket }))),
      ];
      // A series is zero-filled over its period: an open-ended one from the
      // oldest record to a task due in 2099 is days enough to be refused.
      const period = (field: string) => ({ dateRange: { field, preset: "last_365_days" } });
      const sums = [
        ...fields.filter((f) => f.report?.measure).map((f) => f.key),
        ...(object === "deal" ? ["daysToClose", "daysInStage"] : []),
      ];
      const measures = [{ fn: "count" }, ...sums.map((field) => ({ fn: "sum", field }))];
      if (sums[0]) for (const fn of ["avg", "min", "max"]) measures.push({ fn, field: sums[0] });
      // An object's queries at once: the reports pool runs three at a time, as a dashboard does.
      await Promise.all(
        groupings.flatMap((groupBy) =>
          measures.map(async (measure) => {
            const result = await run({
              object,
              measure,
              ...(groupBy ? { groupBy } : {}),
              ...(groupBy?.bucket ? period(String(groupBy.field)) : {}),
            });
            expect(result.kind, `${object} ${JSON.stringify(groupBy)} ${JSON.stringify(measure)}`).toBe(
              !groupBy ? "metric" : groupBy.bucket ? "series" : "groups",
            );
            runs += 1;
          }),
        ),
      );
    }
    // Leads alone are 30 groupings; the whole matrix is a few hundred queries.
    expect(runs).toBeGreaterThan(250);
    // It grows with every field the catalogue offers (country, region and time zone took it past 5 s;).
  }, 20_000);

  // REP-12: a field the calls carry, whichever phone system logged them, with no CloudTalk keys on the box.
  it("offers talk time once a call carries it, and a campaign only once one does", async () => {
    const [listed] = await listFields(db, { object: "call" });
    const keys = listed!.fields.map((f) => f.key);
    expect(keys).toContain("talkTimeSec");
    const [anyCampaign] = (await db.execute(dsql`SELECT EXISTS (SELECT 1 FROM calls WHERE campaign <> '') AS found`)) as unknown as Array<{ found: boolean }>;
    expect(keys.includes("campaign")).toBe(Boolean(anyCampaign?.found));
    expect((await metric({ object: "call", owner: rena, measure: { fn: "sum", field: "talkTimeSec" } })).value).toBe(120);
  });

  it("adds a group's rows and its Other up to the whole, for every single-valued field", async () => {
    for (const object of REPORT_OBJECTS) {
      const [listed] = await listFields(db, { object });
      const scope = object === "deal" ? { pipeline: pipelineSlug } : {};
      const whole = await metric({ object, ...scope });
      await Promise.all(
        listed!.fields
          .filter((f) => f.report?.group)
          .map(async (field) => {
            const split = await groups({ object, ...scope, groupBy: { field: field.key }, limit: 1 });
            const total = split.rows.reduce((acc, row) => acc + row.value, 0) + (split.other?.value ?? 0);
            expect(total, `${object}.${field.key}`).toBe(whole.value);
          }),
      );
    }
    // Money too, in one currency.
    const usd = await metric({ object: "deal", pipeline: pipelineSlug, measure: { fn: "sum", field: "valueCentimes", currency: "USD" } });
    const byOwner = await groups({
      object: "deal",
      pipeline: pipelineSlug,
      measure: { fn: "sum", field: "valueCentimes", currency: "USD" },
      groupBy: { field: "ownerId" },
      limit: 1,
    });
    expect(BigInt(byOwner.rows[0]!.valueCentimes!) + BigInt(byOwner.other!.valueCentimes!)).toBe(BigInt(usd.money![0]!.valueCentimes));
  });

  it("sums money per currency, equal to a direct SUM, and never mixes two in a group", async () => {
    const totals = await metric({ object: "deal", pipeline: pipelineSlug, measure: { fn: "sum", field: "valueCentimes" } });
    const direct = (await db.execute(dsql`
      SELECT currency, sum(value_centimes)::text AS total FROM deals
      WHERE pipeline_id = ${pipelineId} AND value_centimes IS NOT NULL
      GROUP BY currency ORDER BY sum(value_centimes) DESC
    `)) as unknown as Array<{ currency: string; total: string }>;
    expect(totals.money).toEqual(direct.map((r) => ({ currency: r.currency, valueCentimes: r.total })));
    expect(totals.money).toEqual([
      { currency: "AED", valueCentimes: "11000000" },
      { currency: "USD", valueCentimes: "9000000" },
    ]);
    expect(totals.value).toBeNull();
    // Grouped by currency, the split itself (design §3.8): one row each, never
    // narrowed to one currency, and never folded into an Other that would add two.
    const byCurrency = {
      object: "deal",
      pipeline: pipelineSlug,
      measure: { fn: "sum", field: "valueCentimes" },
      groupBy: { field: "currency" },
      limit: 1,
    };
    const split = await groups(byCurrency);
    expect(split.currency).toBeUndefined();
    expect(split.other).toBeUndefined();
    expect(split.rows.map((r) => [r.key, r.valueCentimes])).toEqual([
      ["AED", "11000000"],
      ["USD", "9000000"],
    ]);
    expect((await listReportRecords(db, byCurrency, { key: "AED" })).total).toBe(2);

    const aed = await groups({
      object: "deal",
      pipeline: pipelineSlug,
      measure: { fn: "sum", field: "valueCentimes", currency: "aed" },
      groupBy: { field: "ownerId" },
    });
    expect(aed.currency).toBe("AED");
    expect(aed.rows.map((r) => [r.label, r.valueCentimes, r.value])).toEqual([
      ["Bo Ledger", "7000000", 70_000],
      ["Rena Ledger", "4000000", 40_000],
    ]);

    // No currency named: the workspace's default, and only its deals.
    const { defaultCurrency } = await getSettings(db);
    const fallback = await groups({
      object: "deal",
      pipeline: pipelineSlug,
      measure: { fn: "sum", field: "valueCentimes" },
      groupBy: { field: "ownerId" },
    });
    const perOwner = (await db.execute(dsql`
      SELECT owner_id, sum(value_centimes)::text AS total FROM deals
      WHERE pipeline_id = ${pipelineId} AND currency = ${defaultCurrency} AND value_centimes IS NOT NULL
      GROUP BY owner_id
    `)) as unknown as Array<{ owner_id: string; total: string }>;
    expect(fallback.currency).toBe(defaultCurrency);
    expect(Object.fromEntries(fallback.rows.map((r) => [r.key, r.valueCentimes]))).toEqual(
      Object.fromEntries(perOwner.map((r) => [r.owner_id, r.total])),
    );

    // An average is each currency's own: (1M + 2M + 5M + 1M) / 4 in USD.
    const average = await metric({ object: "deal", pipeline: pipelineSlug, measure: { fn: "avg", field: "valueCentimes", currency: "USD" } });
    expect(average).toMatchObject({ value: 22_500, currency: "USD", money: [{ currency: "USD", valueCentimes: "2250000" }] });
  });

  it("buckets leads into the business weeks businessWeekStart gives", async () => {
    const weekly = await series({
      object: "lead",
      filters: [{ field: "ownerId", op: "is_any_of", value: [rena, bo] }],
      groupBy: { field: "createdAt", bucket: "week" },
      // From a week with nothing in it: every week of the period is a point.
      dateRange: { field: "createdAt", from: "2024-08-26", to: "2024-09-22" },
    });
    const expected = new Map<string, number>();
    for (const { owner, at } of leadTimes) {
      if (owner === cleo) continue;
      const week = businessDateString(businessWeekStart(at));
      expected.set(week, (expected.get(week) ?? 0) + 1);
    }
    expect(weekly.points.filter((p) => p.value > 0).map((p) => [p.bucket, p.value])).toEqual([...expected.entries()].sort());
    // The UTC calendar would have put two of them a week early.
    expect(weekly.points.map((p) => [p.bucket, p.value, p.label])).toEqual([
      ["2024-08-26", 0, "Week of 26 Aug 2024"],
      ["2024-09-02", 2, "Week of 2 Sep 2024"],
      ["2024-09-09", 3, "Week of 9 Sep 2024"],
      ["2024-09-16", 2, "Week of 16 Sep 2024"],
    ]);
  });

  it("counts 'me' as the caller, and takes is_any_of and between", async () => {
    expect((await metric({ object: "lead", owner: "me" }, { userId: rena })).value).toBe(5);
    expect((await metric({ object: "lead", owner: bo })).value).toBe(2);
    expect((await refusal({ object: "lead", owner: "me" })).message).toBe('owner: "me" needs a signed-in person.');

    const early = (to: string) =>
      metric({
        object: "lead",
        owner: rena,
        filters: [
          { field: "status", op: "is_any_of", value: ["new", "contacted"] },
          { field: "createdAt", op: "between", value: ["2024-09-02", to] },
        ],
      });
    // Both days counted, on Dubai's calendar: the contacted lead is there.
    expect((await early("2024-09-09")).value).toBe(3);
    expect((await early("2024-09-08")).value).toBe(2);
    expect(
      (
        await metric({
          object: "deal",
          pipeline: pipelineSlug,
          filters: [{ field: "valueCentimes", op: "between", value: [1_000_000, "2000000"] }],
        })
      ).value,
    ).toBe(3);
  });

  it("makes one group of a lead source however it was typed, and folds the tail into Other", async () => {
    const sources = await groups({ object: "lead", owner: rena, groupBy: { field: "leadSource" } });
    expect(sources.rows.map((r) => [r.key, r.label, r.value])).toEqual([
      ["lusha", "Lusha", 3],
      ["linkedin", "LinkedIn", 1],
      [null, "None", 1],
    ]);
    // The leads list matches a source however it is typed, so the row opens it.
    expect(sources.rows[0]!.href).toBe(`/leads?status=&leadSource=lusha&owner=${rena}`);
    expect(sources.rows[2]!.href).toBe(`/leads?status=&leadSource=-&owner=${rena}`);

    const folded = await groups({ object: "lead", owner: rena, groupBy: { field: "leadSource" }, limit: 1 });
    expect(folded.rows.map((r) => [r.key, r.value])).toEqual([["lusha", 3]]);
    expect(folded.other).toEqual({ value: 2 });

    // A size reads as the dropdowns name it, not as its key tidied ("Sme").
    const sizes = await groups({ object: "lead", owner: rena, groupBy: { field: "companySize" } });
    expect(sizes.rows.map((r) => [r.key, r.label, r.value])).toEqual([
      [null, "None", 4],
      ["sme", "SME (50–249)", 1],
    ]);

    const filtered = (filter: Record<string, unknown>, owner = rena) =>
      metric({ object: "lead", owner, filters: [filter] }).then((m) => m.value);
    expect(await filtered({ field: "leadSource", op: "is", value: "LUSHA" })).toBe(3);
    expect(await filtered({ field: "leadSource", op: "contains", value: "lush" })).toBe(3);
    // A lead with no source is none of them: LinkedIn and the converted one.
    expect(await filtered({ field: "leadSource", op: "is_none_of", value: ["lusha"] })).toBe(2);
    expect(await filtered({ field: "leadSource", op: "is", value: "Referral" }, bo)).toBe(1);
    // "0%" is text: escaped, it finds "100% fintech" and not "1000 fintech".
    expect(await filtered({ field: "vertical", op: "contains", value: "0%" })).toBe(1);
  });

  it("reads deal stages in one pipeline, the default one when none is named", async () => {
    const home = (await defaultPipeline(db))!;
    const homeStages = await db
      .select({ id: schema.pipelineStages.id })
      .from(schema.pipelineStages)
      .where(eq(schema.pipelineStages.pipelineId, home.id));
    const cleos = await groups({ object: "deal", owner: cleo, groupBy: { field: "stageId" } });
    expect(cleos.rows.reduce((acc, r) => acc + r.value, 0)).toBe(2);
    for (const row of cleos.rows) expect(homeStages.map((s) => s.id)).toContain(row.key);
    // Rena's are all in this file's pipeline, so the default one holds none of them.
    expect((await groups({ object: "deal", owner: rena, groupBy: { field: "stageId" } })).rows).toEqual([]);

    const renas = await groups({ object: "deal", owner: rena, pipeline: pipelineSlug, groupBy: { field: "stageId" } });
    // In stage order, each opening the board on the stage and its status.
    expect(renas.rows.map((r) => [r.label, r.value])).toEqual([
      ["Qualified", 2],
      ["Proposal", 1],
      ["Won", 1],
    ]);
    expect(renas.rows[0]!.href).toBe(`/deals?pipeline=${pipelineSlug}&stage=q&owner=${rena}&status=open`);
    expect(renas.rows[2]!.href).toBe(`/deals?pipeline=${pipelineSlug}&stage=w&owner=${rena}&status=won`);
    // A period is something the board cannot narrow by, so no link.
    const dated = await groups({
      object: "deal",
      owner: rena,
      pipeline: pipelineSlug,
      groupBy: { field: "stageId" },
      dateRange: { field: "createdAt", preset: "all_time" },
    });
    expect(dated.rows[0]!.href).toBe(`/deals?pipeline=${pipelineSlug}&stage=q&owner=${rena}&status=open`);
    const windowed = await groups({
      object: "deal",
      owner: rena,
      pipeline: pipelineSlug,
      groupBy: { field: "stageId" },
      dateRange: { field: "createdAt", from: "2024-01-01", to: "2024-12-31" },
    });
    expect(windowed.rows[0]!.href).toBeUndefined();
  });

  it("follows the financial year in its quarters and years", async () => {
    const byYear = (on: DbOrTx) =>
      series({ object: "deal", pipeline: pipelineSlug, groupBy: { field: "wonAt", bucket: "year" } }, on);
    expect((await byYear(db)).points.map((p) => [p.bucket, p.value])).toEqual([["2024-01-01", 2]]);
    // Set inside a transaction that never commits; the engine reads its
    // settings through the connection it is given.
    const undo = new Error("rollback");
    await db
      .transaction(async (tx) => {
        await setSetting(tx, "fiscal_year_start_month", "4", rena);
        expect((await byYear(tx)).points.map((p) => [p.bucket, p.value, p.label])).toEqual([
          ["2023-04-01", 1, "Apr 2023–Mar 2024"],
          ["2024-04-01", 1, "Apr 2024–Mar 2025"],
        ]);
        throw undo;
      })
      .catch((e) => {
        if (e !== undo) throw e;
      });
  });

  // Bastian's acceptance test: "Last month" is 00:
  // 00:00 on the business clock.
  it("runs last month from midnight to midnight on the business clock", async () => {
    const lastMonth = { object: "lead", owner: cleo, dateRange: { field: "createdAt", preset: "last_month" } };
    const now = new Date("2026-10-05T08:00:00Z");
    expect((await metric(lastMonth, { now })).value).toBe(2);
    const records = await listReportRecords(db, lastMonth, {}, { now });
    expect(records.total).toBe(2);
    expect(records.rows.map((r) => r.label)).toEqual(["Lead 10 Ledger", "Lead 9 Ledger"]);
  });

  // Bastian's acceptance test: clicking a number lists exactly as many records.
  it("lists exactly the records behind every number", async () => {
    const byStage = await groups({ object: "lead", owner: rena, groupBy: { field: "status" } });
    expect(byStage.rows.map((r) => [r.key, r.label, r.value])).toEqual([
      ["new", "New", 2],
      ["contacted", "Contacted", 1],
      ["discovery_booked", "Discovery booked", 1],
      ["converted", "Converted", 1],
    ]);
    expect(byStage.rows[0]!.href).toBe(`/leads?status=new&owner=${rena}`);
    for (const row of byStage.rows) {
      const records = await listReportRecords(db, { object: "lead", owner: rena, groupBy: { field: "status" } }, { key: row.key });
      expect(records.total, row.label).toBe(row.value);
      expect(records.rows, row.label).toHaveLength(row.value);
      for (const record of records.rows) expect(record.href).toBe(`/leads/${record.id}`);
    }

    const sourceQuery = { object: "lead", owner: rena, groupBy: { field: "leadSource" }, limit: 1 };
    const other = await listReportRecords(db, sourceQuery, { other: true });
    expect(other.total).toBe(2);
    expect((await listReportRecords(db, sourceQuery, { key: null })).total).toBe(1);
    // Paged: the second page holds the rest.
    const paged = await listReportRecords(db, sourceQuery, { key: "lusha", limit: 2, offset: 2 });
    expect([paged.total, paged.rows.length]).toEqual([3, 1]);

    const weekQuery = {
      object: "lead",
      filters: [{ field: "ownerId", op: "is_any_of", value: [rena, bo] }],
      groupBy: { field: "createdAt", bucket: "week" },
    };
    expect((await listReportRecords(db, weekQuery, { bucket: "2024-09-09" })).total).toBe(3);

    // Money: the records behind one owner's AED total.
    const aed = await listReportRecords(
      db,
      { object: "deal", pipeline: pipelineSlug, measure: { fn: "sum", field: "valueCentimes", currency: "AED" }, groupBy: { field: "ownerId" } },
      { key: bo },
    );
    expect(aed.rows.map((r) => r.label)).toEqual(["Deal 5"]);
    expect(aed.rows[0]!.href).toBe(`/deals/${made.deals[4]}`);
  });

  it("counts tasks, calls and activities by what they are", async () => {
    const tasks = await groups({ object: "task", owner: rena, groupBy: { field: "status" }, sort: "natural" });
    expect(tasks.rows.map((r) => [r.key, r.value, r.href ?? null])).toEqual([
      ["open", 1, null],
      ["done", 1, `/tasks?status=done&owner=${rena}`],
      ["overdue", 1, `/tasks?status=overdue&owner=${rena}`],
    ]);
    const calls = await groups({ object: "call", owner: rena, groupBy: { field: "connected" } });
    expect(calls.rows.map((r) => [r.label, r.value])).toEqual([
      ["No", 1],
      ["Yes", 1],
    ]);
    const minutes = await metric({ object: "activity", owner: rena, measure: { fn: "sum", field: "durationMinutes" } });
    expect(minutes.value).toBe(15);
    const closing = await metric({ object: "deal", pipeline: pipelineSlug, owner: bo, measure: { fn: "max", field: "daysToClose" } });
    // Bo's lost deal closed 59 days after it was created; the won one 16.
    expect(closing.value).toBe(59);
  });

  // Anselm: what a standup number needed, added to the engine for every record type.
  it("counts the different values a field holds, and reads the owner off any person field", async () => {
    const ours = { field: "ownerId", op: "is_any_of", value: [rena, bo, cleo] };
    const callers = await groups({ object: "call", groupBy: { field: "ownerId" }, filters: [ours] });
    const distinct = await metric({ object: "call", measure: { fn: "distinct", field: "ownerId" }, filters: [ours] });
    expect(distinct.value).toBe(callers.rows.filter((r) => r.key !== null).length);
    expect(distinct.value).toBeGreaterThan(0);
    const records = await listReportRecords(db, { object: "call", measure: { fn: "distinct", field: "ownerId" }, filters: [ours] }, {});
    expect(records.total).toBe(distinct.value);
    // Whoever logged a note sent it, so both readings are Rena's.
    expect((await metric({ object: "activity", owner: rena, ownerField: "sentBy" })).value).toBe((await metric({ object: "activity", owner: rena })).value);
    expect((await refusal({ object: "deal", measure: { fn: "distinct", field: "valueCentimes" } })).message).toBe(
      "measure.field: Value (valueCentimes) cannot be counted with distinct; list_fields gives each field's report uses.",
    );
    expect((await refusal({ object: "activity", owner: rena, ownerField: "kind" })).message).toBe("ownerField: Kind is not a person; send a user field.");
  });

  it("refuses what it cannot run, naming the part of the query", async () => {
    const unknown = await refusal({ object: "lead", groupBy: { field: "nope" } });
    expect(unknown.message).toBe("groupBy.field: leads have no field “nope”; list_fields names the ones they have.");
    expect(unknown.unavailable).toBe("nope");
    // The same check without running anything: what a widget is saved through.
    await expect(checkReport(db, { object: "lead", groupBy: { field: "nope" } })).rejects.toThrow(unknown.message);
    await expect(checkReport(db, { object: "lead", groupBy: { field: "status" } })).resolves.toBeUndefined();
    expect(
      (await refusal({ object: "deal", pipeline: pipelineSlug, filters: [{ field: "stageId", op: "is", value: "stg_elsewhere" }] }))
        .message,
    ).toBe("filters.0.value: “stg_elsewhere” is not a stage of this pipeline; list_pipelines gives each stage's id.");
    expect((await refusal({ object: "deal", filters: [{ field: "status", op: "is", value: "pending" }] })).message).toBe(
      "filters.0.value: “pending” is not a Status: send one of open, won, lost.",
    );
    expect((await refusal({ object: "lead", filters: [{ field: "status", op: "contains", value: "ne" }] })).message).toBe(
      "filters.0.op: Stage takes is, is_not, is_any_of, is_none_of, is_empty, is_not_empty.",
    );
    expect((await refusal({ object: "deal", measure: { fn: "sum", field: "valueCentimes", currency: "XTS" } })).message).toMatch(
      /^measure\.currency: XTS is not one of this workspace's currencies/,
    );
    expect((await refusal({ object: "contact", owner: "me" }, { userId: rena })).message).toBe(
      'owner: contacts have no owner; leave owner out, or send "anyone".',
    );
    expect((await refusal({ object: "lead", groupBy: { field: "createdAt" } })).message).toBe(
      "groupBy.bucket: send day, week, month, quarter or year to group by Received.",
    );
    expect((await refusal({ object: "lead", pipeline: pipelineSlug })).message).toBe("pipeline: only opportunities belong to a pipeline.");
  });

  // A row links to a list only where that list shows exactly its records.
  it("links no sum, since the board would show every currency's deals under it", async () => {
    const usd = await groups({
      object: "deal",
      pipeline: pipelineSlug,
      measure: { fn: "sum", field: "valueCentimes", currency: "USD" },
      groupBy: { field: "stageId" },
    });
    expect(usd.rows.map((r) => [r.label, r.href])).toEqual([
      ["Qualified", undefined],
      ["Proposal", undefined],
      ["Won", undefined],
      ["Lost", undefined],
    ]);
  });

  it("links no group under a filter the list has no parameter for", async () => {
    const fintech = await groups({
      object: "lead",
      owner: rena,
      groupBy: { field: "status" },
      filters: [{ field: "vertical", op: "is", value: "100% fintech" }],
    });
    expect(fintech.rows.map((r) => [r.key, r.value, r.href])).toEqual([["new", 1, undefined]]);
  });

  it("links no Unassigned group, since no list has a word for no owner", async () => {
    // Inserted here rather than through lead(): the weekly check counts every lead() but Cleo's.
    const source = `unowned-${Date.now()}`;
    const [contactId, leadId] = [newId("cnt"), newId("lead")];
    made.contacts.push(contactId);
    made.leads.push(leadId);
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Unowned", lastName: "Ledger" });
    await db.insert(schema.leads).values({ id: leadId, contactId, brandId, ownerId: null, leadSource: source });
    const byOwner = await groups({
      object: "lead",
      groupBy: { field: "ownerId" },
      filters: [{ field: "leadSource", op: "is", value: source }],
    });
    expect(byOwner.rows.map((r) => [r.key, r.label, r.value, r.href])).toEqual([[null, "Unassigned", 1, undefined]]);
  });

  // The tail's own average, not the average of its groups' averages (12,500).
  it("averages Other over the records it folds", async () => {
    const byStatus = await groups({
      object: "deal",
      pipeline: pipelineSlug,
      measure: { fn: "avg", field: "valueCentimes", currency: "USD" },
      groupBy: { field: "status" },
      limit: 1,
    });
    expect(byStatus.rows.map((r) => [r.key, r.valueCentimes])).toEqual([["won", "5000000"]]);
    const [direct] = (await db.execute(dsql`
      SELECT round(avg(value_centimes))::text AS avg FROM deals
      WHERE pipeline_id = ${pipelineId} AND currency = 'USD' AND value_centimes IS NOT NULL AND status <> 'won'
    `)) as unknown as Array<{ avg: string }>;
    expect(byStatus.other).toEqual({ value: 13_333.33, valueCentimes: direct!.avg });
    expect(direct!.avg).toBe("1333333");
  });

  it("runs on a read-only pool that stops a statement after five seconds", async () => {
    const reports = reportsDb();
    const read = async (setting: string) =>
      Object.values(((await reports.execute(dsql.raw(`SHOW ${setting}`))) as unknown as Array<Record<string, string>>)[0]!)[0];
    expect(await read("statement_timeout")).toBe("5s");
    expect(await read("application_name")).toBe("fennec-reports");
    // Drizzle wraps the driver's refusal; read_only_sql_transaction is 25006.
    const write = await reports.execute(dsql`UPDATE users SET name = name WHERE id = ${rena}`).then(
      () => undefined,
      (e: { cause?: { code?: string; message?: string } }) => e.cause,
    );
    expect(write).toMatchObject({ code: "25006", message: expect.stringMatching(/read-only transaction/) });
  });
});
