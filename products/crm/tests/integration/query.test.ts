import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/** Never a row its person's list tool leaves out, never a write, and the numbers plain SQL gives. */
describe("queries over Fennec's records", () => {
  let db: typeof import("@/db/client").db;
  let queriesDb: typeof import("@/db/client").queriesDb;
  let schema: typeof import("@/db/schema");
  let sql: typeof import("drizzle-orm").sql;
  let serve: (caller: { userId: string; role: string }) => import("@/mcp/server").FennecTools;

  const tag = newId("q").toLowerCase();
  const id = (name: string) => `${name}_${tag}`;
  const member = { userId: id("usr_member"), role: "member" };
  const admin = { userId: id("usr_admin"), role: "admin" };
  // Words that are only on rows nobody gets here, looked for in every way a query has.
  const HIDDEN = `hidden-${tag}`;
  const DAY = 86_400_000;
  const now = Date.now();
  const ago = (days: number) => new Date(now - days * DAY);

  type Answer = { columns: string[]; rows: unknown[][]; more: string | null; notes: string[] };
  const call = async (caller: typeof member, method: string, params: object) => {
    const res = await serve(caller).handle({ method, params });
    if (res.error) throw new Error(res.error.message);
    return res.result as { isError?: boolean; content: Array<{ text: string }>; structuredContent?: Answer };
  };
  const run = async (text: string, caller = member): Promise<Answer> => {
    const res = await call(caller, "query/run", { sql: text });
    if (res.isError) throw new Error(res.content[0]!.text);
    return res.structuredContent!;
  };
  const tool = async (caller: typeof member, name: string, args: object = {}) => JSON.parse((await call(caller, "tools/call", { name, arguments: args })).content[0]!.text) as any;

  beforeAll(async () => {
    ({ db, queriesDb } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ sql } = await import("drizzle-orm"));
    const { buildServer } = await import("@/mcp/server");
    const { buildWriteLayer, crm } = await import("@/mcp/runtime");
    const { buildAuditContext } = await import("@/mcp/audit");
    serve = (caller) => buildServer(crm, buildWriteLayer(caller), caller, buildAuditContext({ ...caller, keyId: "foxden_gateway" }));

    const { brands, users, pipelines, pipelineStages, companies, contacts, leads, deals, tasks, calls, activities, discoveryMeetings, customFieldDefs } = schema;
    await db.insert(brands).values({ id: id("br"), name: "Q", slug: id("br") });
    await db.insert(users).values([member, admin].map((u) => ({ id: u.userId, email: `${u.userId}@test.local`, name: u.role === "admin" ? "Ada Admin" : "Mel Member", role: u.role as "admin" | "member" })));
    await db.insert(pipelines).values({ id: id("pip"), brandId: id("br"), name: "Q", slug: id("pip") });
    await db.insert(pipelineStages).values({ id: id("stg"), pipelineId: id("pip"), name: "Proposal", slug: "proposal", position: 0 });
    await db.insert(companies).values([
      { id: id("cmp"), name: `Acme ${tag}` },
      { id: id("cmp_test"), name: HIDDEN, isTest: true },
    ]);
    await db.insert(contacts).values([
      { id: id("cnt"), firstName: "Ann", lastName: "One", companyId: id("cmp") },
      { id: id("cnt_archived"), firstName: HIDDEN, companyId: id("cmp"), archivedAt: ago(1) },
      { id: id("cnt_test"), firstName: HIDDEN, companyId: id("cmp_test") },
    ]);
    await db.insert(customFieldDefs).values([
      { id: id("cf1"), entity: "deal", key: `size_${tag}`.slice(0, 40), label: `Size ${tag}`, type: "number", position: 1 },
      { id: id("cf2"), entity: "deal", key: `due_${tag}`.slice(0, 40), label: `Due ${tag}`, type: "date", position: 2 },
    ]);
    const custom = (size: unknown, due: unknown) => ({ [`size_${tag}`.slice(0, 40)]: size, [`due_${tag}`.slice(0, 40)]: due });
    const deal = { pipelineId: id("pip"), stageId: id("stg"), contactId: id("cnt"), companyId: id("cmp"), ownerId: member.userId };
    await db.insert(deals).values([
      { ...deal, id: id("dl_stale"), title: "Stale", valueCentimes: 1_000n, currency: "USD", idleDays: 40, customFields: custom(12.5, "2026-03-01") },
      { ...deal, id: id("dl_tasked"), title: "Tasked", valueCentimes: 9_007_199_254_740_993n, currency: "EUR", idleDays: 50, customFields: custom("not a number", "not a day") },
      // Won at half past midnight on 1 December in Dubai, still November in UTC.
      { ...deal, id: id("dl_won"), title: "100% won", valueCentimes: 2_500n, currency: "USD", status: "won", wonAt: new Date("2026-11-30T20:30:00Z"), ownerId: admin.userId },
      { ...deal, id: id("dl_old"), title: "Long closed", valueCentimes: 500n, currency: "USD", status: "lost", lostAt: ago(400), updatedAt: ago(400) },
      { ...deal, id: id("dl_test"), title: HIDDEN, valueCentimes: 99_999n, currency: "USD", companyId: id("cmp_test"), contactId: id("cnt_test"), idleDays: 60 },
    ]);
    const lead = { brandId: id("br"), ownerId: member.userId };
    await db.insert(leads).values([
      { ...lead, id: id("lead"), contactId: id("cnt"), companyId: id("cmp"), leadSource: "Trade Show" },
      { ...lead, id: id("lead_2"), contactId: id("cnt"), companyId: id("cmp"), leadSource: "trade_show", ownerId: admin.userId },
      { ...lead, id: id("lead_test"), contactId: id("cnt_test"), companyId: id("cmp_test"), message: HIDDEN },
    ]);
    await db.insert(tasks).values([
      { id: id("tsk_open"), title: "Call them", dealId: id("dl_tasked"), ownerId: member.userId, dueAt: ago(2) },
      { id: id("tsk_done"), title: "Done", dealId: id("dl_stale"), ownerId: admin.userId, completedAt: ago(1) },
      { id: id("tsk_dismissed"), title: HIDDEN, dealId: id("dl_stale"), ownerId: member.userId, dismissedAt: ago(1) },
    ]);
    const dial = (name: string, more: object) => ({ id: id(name), providerCallId: id(name), direction: "outbound" as const, startedAt: ago(1), ownerId: member.userId, talkTimeSec: 90, connected: true, ...more });
    await db.insert(calls).values([dial("call", { contactId: id("cnt"), campaign: "Autumn" }), dial("call_nobody", { talkTimeSec: 0, connected: false }), dial("call_test", { contactId: id("cnt_test"), aiNotes: HIDDEN })]);
    const note = (name: string, contactId: string, body: string) => ({ id: id(name), kind: "note" as const, subjectType: "contact" as const, subjectId: contactId, contactId, title: "Note", body, occurredAt: ago(1) });
    await db.insert(activities).values([note("act", id("cnt"), "x".repeat(3_000)), note("act_test", id("cnt_test"), HIDDEN)]);
    const meeting = (name: string, of: string, outcome: string) => ({ id: id(name), leadId: id(of), companyId: id("cmp"), googleEventId: id("evt"), scheduledAt: new Date(now - 5 * DAY), bookedAt: ago(9), outcome });
    await db.insert(discoveryMeetings).values([meeting("mtg_1", "lead", "sat"), meeting("mtg_2", "lead_2", "sat"), meeting("mtg_test", "lead_test", "sat")]);
  });
  afterAll(async () => {
    await (await import("@/db/client")).closeDb();
  });

  /** Every page of each type's own list tool, without the test records it badges. */
  const LISTED: Record<string, (caller: typeof member) => Promise<string[]>> = {
    lead: async (c) => (await tool(c, "list_leads", { realOnly: true, limit: 200 })).rows.map((r: any) => r.lead.id),
    contact: async (c) => (await tool(c, "list_contacts", { limit: 100 })).rows.filter((r: any) => !r.testRecord).map((r: any) => r.contact.id),
    company: async (c) => (await tool(c, "list_companies", { limit: 200 })).filter((r: any) => !r.company.isTest).map((r: any) => r.company.id),
    deal: async (c) => (await tool(c, "list_deals", { includeClosed: true, limit: 200 })).rows.filter((r: any) => !r.testRecord).map((r: any) => (r.deal ?? r).id),
    task: async (c) => (await tool(c, "list_tasks", { limit: 200 })).map((r: any) => r.id),
    call: async (c) => (await tool(c, "list_recent_calls", { periodDays: 365, limit: 100 })).rows.map((r: any) => r.id),
    activity: async (c) => (await tool(c, "timeline", { contactId: id("cnt"), limit: 200 })).map((r: any) => r.id),
    meeting: async (c) => (await Promise.all([id("lead"), id("lead_2")].map((leadId) => tool(c, "list_discovery_meetings", { leadId })))).flatMap((r) => r.meetings.map((m: any) => m.id)),
  };

  it("gives a member and an admin the rows their list tool gives them, type by type", async () => {
    const { result } = await serve(member).handle({ method: "query/describe" });
    expect((result as { types: Array<{ name: string }> }).types.map((t) => t.name).sort()).toEqual(Object.keys(LISTED).sort());
    for (const caller of [member, admin]) {
      for (const [type, listed] of Object.entries(LISTED)) {
        // Another test's rows may be there too: a timeline and a Meetings box are asked for by record.
        const own = type === "activity" ? ` where contact_id = '${id("cnt")}'` : type === "meeting" ? ` where company_id = '${id("cmp")}'` : "";
        const ids = (await run(`select id from fennec.${type}${own} limit 1000`, caller)).rows.map(([v]) => String(v)).sort();
        expect(ids.length, type).toBeGreaterThan(0);
        expect(ids, `${type} for ${caller.role}`).toEqual((await listed(caller)).sort());
      }
    }
  });

  it("does not let a hidden row be found, counted, joined to or guessed at", async () => {
    for (const probe of [
      `select count(*) from fennec.lead where message like '${HIDDEN}%'`,
      `select count(*) from fennec.contact where first_name = '${HIDDEN}'`,
      `select count(*) from fennec.company where name >= 'hidden-' and name < 'hidden-z'`,
      `select count(*) from fennec.deal where value_centimes = 99999 or title = '${HIDDEN}'`,
      `select count(*) from fennec.task where title = '${HIDDEN}'`,
      `select count(*) from fennec.call where notes ilike '%${HIDDEN}%'`,
      `select count(*) from fennec.activity where body = '${HIDDEN}'`,
      `select count(*) from fennec.meeting where id = '${id("mtg_test")}'`,
      `select count(*) from fennec.deal d where exists (select 1 from fennec.task t where t.deal_id = d.id and t.title = '${HIDDEN}')`,
      `select count(*) from fennec.deal d join fennec.contact c on d.contact_id = c.id where c.first_name = '${HIDDEN}'`,
      `select count(*) from fennec.company c left join fennec.contact p on p.company_id = c.id where p.first_name = '${HIDDEN}'`,
    ]) {
      expect((await run(probe, admin)).rows, probe).toEqual([[0]]);
    }
    // What a tool keeps back, or no tool shows, is not a field.
    for (const [type, field] of [["deal", "is_test"], ["deal", "partner_pct"], ["contact", "archived_at"], ["contact", "custom_fields"], ["call", "recording_url"], ["call", "payload"], ["task", "dismissed_at"], ["activity", "transcript"]]) {
      for (const q of [`select ${field} from fennec.${type}`, `select id from fennec.${type} where ${field} is null`, `select id from fennec.${type} order by ${field}`, `select count(*) from fennec.${type} group by ${field}`]) {
        await expect(run(q, admin), q).rejects.toThrow(new RegExp(`no field ${field}`));
      }
    }
  });

  it("answers in the business's days, money and names", async () => {
    const mine = `d.company_id = '${id("cmp")}'`;
    // The stale one has only a done and a dismissed task.
    expect((await run(`select d.title, d.owner_name, d.stage_name from fennec.deal d where ${mine} and d.status = 'open' and d.idle_days > 30 and not exists (select 1 from fennec.task t where t.deal_id = d.id and t.completed_at is null)`)).rows).toEqual([["Stale", "Mel Member", "Proposal"]]);
    // 1 December in Dubai, on either side of the comparison, and in its bucket.
    expect((await run(`select title, won_at, day(won_at), month(won_at), week(won_at) from fennec.deal d where ${mine} and won_at = '2026-12-01'`)).rows).toEqual([["100% won", "2026-11-30T20:30:00Z", "2026-12-01", "2026-12-01", "2026-11-30"]]);
    expect((await run(`select title from fennec.deal d where ${mine} and won_at <= '2026-11-30'`)).rows).toEqual([]);
    // Each currency apart, exact past what a number holds.
    expect((await run(`select currency, sum(value_centimes) as value, count(*) filter (where status = 'won') as won from fennec.deal d where ${mine} group by currency order by currency`)).rows).toEqual([["EUR", "9007199254740993", 0], ["USD", 4000, 1]]);
    expect((await run(`select title from fennec.deal d where ${mine} and title like '100\\% %'`)).rows).toEqual([["100% won"]]);
    // Two spellings of one source, and two people in one meeting.
    expect((await run(`select lead_source, count(*) as leads from fennec.lead where company_id = '${id("cmp")}' group by lead_source`)).rows).toEqual([["trade_show", 2]]);
    expect((await run(`select outcome, count(*) as people, count(distinct meeting) as meetings from fennec.meeting where company_id = '${id("cmp")}' group by outcome`)).rows).toEqual([["sat", 2, 1]]);
    // Past its time is overdue and not open, which list_tasks counts together: the field says so.
    expect((await run(`select status, count(*) from fennec.task where deal_id = '${id("dl_tasked")}' and completed_at is null group by status`)).rows).toEqual([["overdue", 1]]);
    const task = (await serve(member).handle({ method: "query/describe", params: { type: "task" } })).result as { type: { fields: Array<{ name: string; note?: string }> } };
    expect(task.type.fields.find((f) => f.name === "status")!.note).toMatch(/overdue, not open.*completed_at is null/);
    expect((await run(`select count(*) from fennec.deal where owner_id = me() and company_id = '${id("cmp")}'`, admin)).rows).toEqual([[1]]);
    const long = await run(`select body from fennec.activity where contact_id = '${id("cnt")}'`);
    expect(String(long.rows[0]![0])).toHaveLength(2_001);
    expect(long.notes).toEqual([expect.stringContaining("external parties"), expect.stringContaining("body: cut at 2,000 characters")]);
  });

  it("reads an own field, and one whose stored value is not of its type as empty", async () => {
    const [size, due] = [`custom.size_${tag}`.slice(0, 47), `custom.due_${tag}`.slice(0, 46)];
    expect((await run(`select title, ${size}, ${due} from fennec.deal where company_id = '${id("cmp")}' and idle_days >= 40 order by title`)).rows).toEqual([["Stale", 12.5, "2026-03-01"], ["Tasked", null, null]]);
    expect((await run(`select title from fennec.deal where ${size} > 10 and ${due} < '2026-03-02'`)).rows).toEqual([["Stale"]]);
  });

  it("runs the example each type's schema gives, for every type", async () => {
    for (const type of Object.keys(LISTED)) {
      const { result } = await serve(member).handle({ method: "query/describe", params: { type } });
      const { example, fields } = (result as { type: { example: string; fields: Array<{ name: string }> } }).type;
      await run(example);
      // Every published field is one Postgres can read, and sort by.
      for (let i = 0; i < fields.length; i += 20) await run(`select ${fields.slice(i, i + 20).map((f) => f.name).join(", ")} from fennec.${type} order by ${fields[i]!.name} limit 3`);
    }
  });

  it("runs where nothing can be written and nothing runs for long, and is recorded and switched off by record type", async () => {
    await expect(queriesDb().execute(sql`DELETE FROM tasks`)).rejects.toMatchObject({ cause: { code: "25006" } });
    expect((await queriesDb().execute(sql`SHOW statement_timeout`))[0]).toEqual({ statement_timeout: "5s" });

    const { mcpCallOut, mcpDisabledTools } = schema;
    const recorded = async () => JSON.stringify(await db.select().from(mcpCallOut).where(sql`${mcpCallOut}::text LIKE ${`%${admin.userId}%`}`));
    const secret = `secret-${tag}`;
    const both = `select count(*) from fennec.deal d where d.title = '${secret}' and not exists (select 1 from fennec.task t where t.deal_id = d.id)`;
    await run(both, admin);
    await expect.poll(recorded).toMatch(/query\.deal[\s\S]*query\.task|query\.task[\s\S]*query\.deal/);
    expect(await recorded()).not.toContain(secret);

    await db.insert(mcpDisabledTools).values({ tool: "query.task", reason: "test" } as typeof mcpDisabledTools.$inferInsert);
    try {
      await expect(run(both, admin)).rejects.toThrow(/query\.task refused: tool_disabled/);
      // What did not run is not counted: neither side of a daily cap spends a call on it.
      const { readDirectiveState } = await import("@/modules/mcp-directives/service");
      const counted = async () => (await readDirectiveState(db, { keyRef: "foxden_gateway", identityRef: admin.userId, tool: "query.deal" })).toolCallsToday;
      const before = await counted();
      await expect(run(both, admin)).rejects.toThrow(/refused/);
      expect(await counted()).toBe(before);
      expect((await run(`select count(*) from fennec.deal where company_id = '${id("cmp")}'`, admin)).rows).toEqual([[4]]);
    } finally {
      await db.delete(mcpDisabledTools).where(sql`tool = 'query.task'`);
    }
  });

  it("is off for a record type while a tool that shows the same records is, and caps each type to the call", async () => {
    const { mcpDisabledTools, mcpToolCallLimits } = schema;
    const { result } = await serve(member).handle({ method: "query/describe" });
    const { types } = result as { types: Array<{ name: string; tools: string[] }> };
    const listed = new Set(serve(member).listTools().map((t) => t.name));
    for (const { name, tools } of types) {
      expect(tools.length, name).toBeGreaterThan(0);
      for (const off of tools) {
        expect(listed, `${name}: ${off}`).toContain(off);
        await db.insert(mcpDisabledTools).values({ tool: off });
        try {
          await expect(run(`select id from fennec.${name}`), `${name} with ${off} off`).rejects.toThrow(new RegExp(`query\\.${name} refused.*${off} is switched off`));
        } finally {
          await db.delete(mcpDisabledTools).where(sql`tool = ${off}`);
        }
      }
    }
    // That tool's own cap is its own.
    await db.insert(mcpToolCallLimits).values([{ tool: "get_call", callsPerDay: 0 }, { tool: "query.company", callsPerDay: 2 }]);
    try {
      await run("select id from fennec.call limit 1");
      const capped = { userId: id("usr_capped"), role: "member" };
      const tried = [];
      for (let i = 0; i < 4; i++) tried.push(await run("select id from fennec.company limit 1", capped).then(() => "ran", () => "refused"));
      expect(tried).toEqual(["ran", "ran", "refused", "refused"]);
    } finally {
      await db.delete(mcpToolCallLimits).where(sql`tool in ('get_call', 'query.company')`);
    }
  });

  it("says when a hidden record takes others with it, and finds a time as it was printed", async () => {
    const { deals } = schema;
    await db.insert(deals).values({ id: id("dl_gone"), pipelineId: id("pip"), stageId: id("stg"), contactId: id("cnt_archived"), companyId: id("cmp"), title: "Of an archived person", stageEnteredAt: new Date("2026-05-05T05:05:05.825Z") });
    try {
      const all = `select count(distinct d.id) as n from fennec.deal d %s fennec.contact c on d.contact_id = c.id where d.company_id = '${id("cmp")}'`;
      const [inner, left] = [await run(all.replace("%s", "join")), await run(all.replace("%s", "left join"))];
      expect([inner.rows, left.rows]).toEqual([[[4]], [[5]]]);
      expect([inner.notes, left.notes]).toEqual([[expect.stringMatching(/leaves out archived people, test records.*left join keeps it/)], []]);
      const [[at]] = (await run(`select stage_entered_at from fennec.deal where id = '${id("dl_gone")}'`)).rows as [[string]];
      expect(at).toBe("2026-05-05T05:05:05.825Z");
      expect((await run(`select title from fennec.deal where stage_entered_at = '${at}'`)).rows).toEqual([["Of an archived person"]]);
    } finally {
      await db.delete(deals).where(sql`id = ${id("dl_gone")}`);
    }
  });

  it("keeps the names and kinds saved scripts hold", async () => {
    const file = "src/mcp/query-contract.json";
    const now: Record<string, Record<string, string>> = {};
    const { result } = await serve(member).handle({ method: "query/describe" });
    for (const { name } of (result as { types: Array<{ name: string }> }).types) {
      const described = await serve(member).handle({ method: "query/describe", params: { type: name } });
      const { fields } = (described.result as { type: { fields: Array<{ name: string; kind: string }> } }).type;
      now[name] = Object.fromEntries(fields.filter((f) => !f.name.startsWith("custom.")).map((f) => [f.name, f.kind]));
    }
    // A new name is recorded with UPDATE_MCP_CONTRACT=1; one that goes or changes kind is a hand edit, seen in
    // review.
    const recorded = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as typeof now) : {};
    expect(now).toMatchObject(recorded);
    if (process.env.UPDATE_MCP_CONTRACT === "1") writeFileSync(file, `${JSON.stringify(now, null, 2)}\n`);
    else expect(now, "record new names with UPDATE_MCP_CONTRACT=1").toEqual(recorded);
  });
});
