import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { handleToolRequest, type McpCallStatus, type McpServerOptions, type McpToolDef } from "../src/mcp/server.ts";
import { compileQuery, type LoadedType } from "../src/query/compile.ts";
import { createQueryEngine } from "../src/query/engine.ts";
import { parseQuery, QueryError } from "../src/query/parse.ts";
import { createTurns } from "../src/query/turns.ts";
import type { QueryField, RecordType } from "../src/query/record-type.ts";

/** An agent's query never reaches Postgres as text, and never reads past what its person sees. */

const f = (name: string, kind: QueryField["kind"] = "text", more: Partial<QueryField> = {}): QueryField => ({ name, kind, sql: sql.raw(`raw.${name.replace(".", "_")}`), ...more });
type Ctx = { person: string };
const visible = (ctx: Ctx) => sql`raw.seen_by = ${ctx.person}`;
const deal: RecordType<Ctx> = {
  name: "deal", rowIs: "One deal", leavesOut: "test deals", tools: ["list_deals", "get_deal"], from: sql`deals raw`, base: sql`NOT raw.is_test`, visible,
  fields: () => [
    f("id"), f("title", "text", { authored: true }), f("owner_id"), f("status", "text", { values: [{ value: "open" }, { value: "won" }, { value: "lost" }] }),
    f("lead_source", "text", { values: [{ value: "trade_show", label: "Trade show" }], open: true }), f("value_centimes", "money", { currency: "currency" }), f("currency"),
    f("idle_days", "number"), f("won_at", "datetime"), f("expected_close", "date"), f("custom.renewal_risk", "number"),
  ],
  links: [], example: "select id from fennec.deal",
};
const task: RecordType<Ctx> = {
  name: "task", rowIs: "One task", tools: ["list_tasks"], from: sql`tasks raw`, visible, fields: () => [f("id"), f("title"), f("deal_id"), f("done", "boolean"), f("due_at", "datetime")],
  links: [{ field: "deal_id", to: "deal" }], example: "select id from fennec.task",
};
const load = (t: RecordType<Ctx>): LoadedType => ({ type: t, fields: t.fields({ person: "ada" }) as QueryField[], visible: visible({ person: "ada" }) });
const TYPES = new Map([["deal", load(deal)], ["task", load(task)]]);
// A Tuesday, 01:30 in Dubai and still Monday in UTC.
const CLOCK = { zone: "Asia/Dubai", weekStart: 1, now: new Date("2026-12-21T21:30:00Z"), me: "usr_ada" };

const compiled = (text: string, clock = CLOCK) => {
  const out = compileQuery(parseQuery(text), TYPES, clock);
  return { ...out, ...new PgDialect().sqlToQuery(out.statement) };
};
/** What a query is refused with. */
const refusal = (text: string): string => {
  try {
    compiled(text);
  } catch (e) {
    if (e instanceof QueryError) return e.message;
    throw e;
  }
  return "it ran";
};
const where = (condition: string) => compiled(`select id from fennec.deal where ${condition}`);
/** The parameters a condition brings: all but the person, the limit and the offset. */
const values = (condition: string) => where(condition).params.slice(1, -2);

describe("a query", () => {
  it("becomes one statement in which the access condition is innermost and the agent's words are parameters", () => {
    const q = compiled(`
      select d.title as "Name", count(*) filter (where t.done) AS finished -- how many are done
      from fennec.deal d left join fennec.task t on t.deal_id = d.id and t.title ilike '%drop table%'
      where d.status = 'open' /* only these */ and not exists (select 1 from fennec.task x where x.deal_id = d.id and x.due_at < today())
      group by 1 having count(*) > 2 order by finished desc limit 10;`);
    expect(q.sql).toBe(
      `SELECT left("t0"."f2", 2001) AS "o0", (count(*) FILTER (WHERE "t1"."f2"))::text AS "o1" ` +
        `FROM (SELECT raw.id AS "f0", raw.status AS "f1", raw.title AS "f2" FROM deals raw WHERE (NOT raw.is_test) AND (raw.seen_by = $1)) AS "t0" ` +
        `LEFT JOIN (SELECT raw.deal_id AS "f0", raw.title AS "f1", raw.done AS "f2" FROM tasks raw WHERE (raw.seen_by = $2)) AS "t1" ON ("t1"."f0" = "t0"."f0") AND ("t1"."f1" ILIKE $3::text) ` +
        `WHERE ("t0"."f1" = $4::text) AND (NOT (EXISTS (SELECT 1 FROM (SELECT raw.deal_id AS "f0", raw.due_at AS "f1" FROM tasks raw WHERE (raw.seen_by = $5)) AS "t2" WHERE ("t2"."f0" = "t0"."f0") AND ("t2"."f1" < $6::timestamptz)))) ` +
        `GROUP BY "t0"."f2" HAVING count(*) > $7::numeric ORDER BY count(*) FILTER (WHERE "t1"."f2") DESC NULLS LAST, "t0"."f2" LIMIT $8 OFFSET $9`,
    );
    expect(q.params).toEqual(["ada", "ada", "%drop table%", "open", "ada", "2026-12-21T20:00:00.000Z", "2", 11, 0]);
    expect(q.columns).toEqual([{ name: "Name", kind: "text" }, { name: "finished", kind: "number" }]);
  });

  it("reads a field however it is spelled, and an admin's own field", () => {
    for (const name of ["owner_id", "ownerId", "OWNER_ID", '"owner_id"', "deal.owner_id"]) expect(compiled(`select ${name} from fennec.deal`).sql).toContain(`raw.owner_id AS "f0"`);
    expect(compiled("select d.custom.renewal_risk from fennec.deal d where custom.renewal_risk >= 3").columns).toEqual([{ name: "renewal_risk", kind: "number" }]);
  });

  it("takes a date as the whole day on the business clock, and works moments out before it runs", () => {
    expect(values("won_at = '2026-12-01'")).toEqual(["2026-11-30T20:00:00.000Z", "2026-12-01T20:00:00.000Z"]);
    expect(where("won_at <= '2026-12-31'")).toMatchObject({ sql: expect.stringContaining(`"f0" < $2::timestamptz`) });
    expect(values("won_at <= '2026-12-31'")).toEqual(["2026-12-31T20:00:00.000Z"]);
    expect(values("won_at between '2026-12-01' and '2026-12-02'")).toEqual(["2026-11-30T20:00:00.000Z", "2026-12-02T20:00:00.000Z"]);
    expect(values("won_at > '2026-12-01 09:30' or won_at < '2026-12-01T09:30:00+01:00'")).toEqual(["2026-12-01T05:30:00.000Z", "2026-12-01T08:30:00.000Z"]);
    expect(values("won_at > now() - interval '24 hours'")).toEqual(["2026-12-20T21:30:00.000Z"]);
    // Tuesday the 22nd in Dubai, though it is Monday in UTC.
    const day = (moment: string, clock = CLOCK) => compiled(`select id from fennec.deal where expected_close = ${moment}`, clock).params[1];
    expect([day("today()"), day("days_ago(7)"), day("today() - 7"), day("current_date - interval '1 month'"), day("now()")]).toEqual(["2026-12-22", "2026-12-15", "2026-12-15", "2026-11-22", "2026-12-22"]);
    expect([day("week_start()"), day("week_start(-1)"), day("month_start()"), day("month_start(-10)")]).toEqual(["2026-12-21", "2026-12-14", "2026-12-01", "2026-02-01"]);
    expect(day("week_start()", { ...CLOCK, weekStart: 0 })).toBe("2026-12-20");
    expect(day("today() - interval '1 month'", { ...CLOCK, now: new Date("2026-03-31T12:00:00Z") })).toBe("2026-02-28");
  });

  it("is refused where it is wrong, with what would be right", () => {
    expect(refusal("select title,\n  onwer_id from fennec.deal")).toBe("line 2, column 3: fennec.deal has no field onwer_id. Nearest: owner_id. foxden schema fennec.deal lists them.");
    expect(refusal("select id from fennec.deal where status = 'opne'")).toMatch(/column 43: status is never 'opne'. Nearest: 'open'/);
    expect(refusal("select id from fennec.deal where status = 'Won'")).toMatch(/Nearest: 'won'/);
    expect(refusal("select id from fennec.deal d join fennec.task t on t.title = d.title")).toMatch(/stands on a link: t.deal_id = d.id/);
    expect(refusal("select id from fennec.deal d join fennec.task t on t.deal_id = d.id")).toMatch(/id is in d and t; write d.id or t.id/);
    expect(refusal("select sum(value_centimes) from fennec.deal")).toMatch(/more than one currency. Add currency/);
    expect(refusal("select sum(d.idle_days) from fennec.deal d join fennec.task t on t.deal_id = d.id")).toMatch(/repeats each deal/);
    expect(refusal("select owner_id, count(*) from fennec.deal")).toMatch(/owner_id is neither counted nor grouped by/);
    expect(refusal("select owner_id from fennec.deal where count(*) > 1 group by owner_id")).toMatch(/goes in having/);
    expect(refusal("select id from fennec.deal where won_at > '2026-02-30'")).toMatch(/'2026-02-30' is not a day/);
    expect(refusal("select id from fennec.deal where owner_id = null")).toMatch(/write owner_id is null/);
    expect(refusal("select id from fennec.deal where idle_days > '5'")).toMatch(/idle_days is a number: write it without quotes/);
    expect(refusal("select id from fennec.deal where id not in (select deal_id from fennec.task)")).toMatch(/not exists \(select 1/);
    expect(refusal("select id from deal")).toMatch(/as in fennec.deal/);
    expect(where("lead_source = 'Trade Shows'").notes).toEqual(["lead_source 'Trade Shows' is not on the list of values people choose from. Nearest: 'trade_show'."]);
  });

  it("adds money up in one currency only, and what a join does not repeat", () => {
    for (const ok of [
      "select currency, sum(value_centimes) from fennec.deal group by currency",
      "select currency as c, sum(value_centimes) from fennec.deal group by c",
      "select sum(value_centimes) from fennec.deal where currency = 'USD' and status = 'won'",
      "select sum(value_centimes) filter (where currency = 'USD') from fennec.deal",
    ]) expect(refusal(ok)).toBe("it ran");
    // One deal stands behind many tasks: this one is a trap in any SQL.
    expect(refusal("select d.currency, sum(d.value_centimes) from fennec.task t join fennec.deal d on t.deal_id = d.id group by 1")).toMatch(/repeats each deal/);
    expect(refusal("select sum(value_centimes) from fennec.deal where currency = 'USD' or status = 'won'")).toMatch(/more than one currency/);
  });

  it("counts a row a join repeats only when told to count it once, and says what count(*) counts and which rows are not there", () => {
    const joined = "from fennec.deal d left join fennec.task t on t.deal_id = d.id";
    expect(refusal(`select count(d.id) ${joined}`)).toMatch(/repeats each deal.*count\(distinct d\.id\) counts each deal once/);
    expect(refusal(`select d.owner_id, count(d.title) filter (where t.done) ${joined} group by 1`)).toMatch(/count\(distinct d\.id\)/);
    expect(compiled(`select count(distinct d.id) as deals, count(t.id) as tasks ${joined}`).notes).toEqual([]);
    expect(compiled(`select count(*) ${joined}`).notes).toEqual(["count(*) counts one for each task. count(distinct d.id) counts each deal once."]);
    expect(compiled("select count(*) from fennec.deal").notes).toEqual([]);
    // An inner join to a type that leaves rows out drops what hangs on them; a left join does not.
    const from = (join: string) => compiled(`select t.title from fennec.task t ${join} fennec.deal d on t.deal_id = d.id`).notes.filter((n) => n !== "authored");
    expect(from("join")).toEqual(["fennec.deal leaves out test deals: a row joined to one of those is not in this answer; left join keeps it."]);
    expect(from("left join")).toEqual([]);
    expect(compiled("select id from fennec.task t where not exists (select 1 from fennec.deal d where t.deal_id = d.id)").notes).toEqual(["fennec.deal leaves out test deals: exists does not see them."]);
  });

  it("starts a day at the first instant that is that day, where clocks change at midnight", () => {
    const starts = (zone: string, day: string) => compiled(`select id from fennec.deal where won_at >= '${day}'`, { ...CLOCK, zone }).params[1];
    // 00:00 does not happen: the day starts at 01:00.
    expect(starts("America/Santiago", "2026-09-06")).toBe("2026-09-06T04:00:00.000Z");
    expect(starts("America/Havana", "2026-03-08")).toBe("2026-03-08T05:00:00.000Z");
    expect(starts("Atlantic/Azores", "2026-03-29")).toBe("2026-03-29T01:00:00.000Z");
    // 00:00 happens twice: it starts at the first.
    expect(starts("America/Havana", "2026-11-01")).toBe("2026-11-01T04:00:00.000Z");
    // 23:00 happens twice: the day after starts at its own midnight.
    expect(starts("America/Santiago", "2026-04-05")).toBe("2026-04-05T04:00:00.000Z");
    for (const zone of ["America/Santiago", "America/Havana", "Atlantic/Azores", "Asia/Beirut", "Africa/Cairo", "Asia/Kolkata"]) {
      const local = new Intl.DateTimeFormat("en-CA", { timeZone: zone, dateStyle: "short" });
      for (let d = Date.UTC(2026, 0, 1); d < Date.UTC(2027, 0, 1); d += 86_400_000) {
        const day = new Date(d).toISOString().slice(0, 10);
        const at = Date.parse(String(starts(zone, day)));
        expect([local.format(at), local.format(at - 1) < day], `${zone} ${day}`).toEqual([day, true]);
      }
    }
  });

  it("finds a time as it was printed, and refuses a day no week or month starts on", () => {
    expect(values("won_at = '2026-12-01T09:30:05.825123Z'")).toEqual(["2026-12-01T09:30:05.825123Z"]);
    expect(refusal("select id from fennec.deal where month(won_at) = '2026-12-15'")).toMatch(/first day of its month.*Write '2026-12-01'/);
    expect(refusal("select id from fennec.deal where week(won_at) in ('2026-12-14', today())")).toMatch(/Write '2026-12-21'/);
    for (const ok of ["month(won_at) = month_start(-1)", "week(won_at) = '2026-12-14'", "day(won_at) = today()", "month(won_at) >= '2026-12-15'"]) expect(refusal(`select id from fennec.deal where ${ok}`)).toBe("it ran");
  });

  it("remarks on a few of many values nobody uses", () => {
    expect(where(`lead_source in (${Array.from({ length: 900 }, (_, i) => `'nobody ${i}'`).join(", ")})`).notes).toHaveLength(5);
  });

  it("cannot be made to run anything else, to fail on a row, or to exhaust the server", () => {
    const deep = (open: string, close: string, n: number) => `select id from fennec.deal where ${open.repeat(n)}idle_days > 1${close.repeat(n)}`;
    const hostile: Array<[string, RegExp]> = [
      ["select id from fennec.deal; drop table deals", /one query at a time/],
      ["delete from fennec.deal", /starts with select/],
      ["with x as (select 1) select id from fennec.deal", /with is not taken/],
      ["select id from fennec.deal union select id from fennec.task", /union is not taken/],
      ["select pg_sleep(10) from fennec.deal", /there is no pg_sleep\(\)/],
      ["select constructor(id) from fennec.deal", /there is no constructor\(\)/],
      ["select id from pg_catalog.pg_user", /there is no pg_catalog.pg_user/],
      ["select seen_by from fennec.deal", /no field seen_by/],
      ["select id from fennec.deal where seen_by = 'bob'", /no field seen_by/],
      ["select id from fennec.deal order by is_test", /no field is_test/],
      ["select count(*) from fennec.deal group by raw.is_test", /nothing here is called raw/],
      ["select __proto__ from fennec.deal", /no field __proto__/],
      ["select 1/0 from fennec.deal", /arithmetic is not taken/],
      ["select id from fennec.deal where idle_days / 0 > 1", /arithmetic is not taken/],
      ["select idle_days::text from fennec.deal", /only ::date/],
      ['select "id"" from deals --" from fennec.deal', /is a name here/],
      ["select id from fennec.deal where title = $1", /"\$" has no meaning/],
      ["select id from fennec.deal where title = E'\\x'", /expected/],
      ["select id from fennec.deal where title = 'abc", /never closed/],
      ["select id /* from fennec.deal", /never closed/],
      ["select ïd from fennec.deal", /"ï" has no meaning/],
      ["select id from fennec.deal where title = 'a\0b'", /not plain UTF-8/],
      ["select id from fennec.deal where title = '\ud800'", /not plain UTF-8/],
      ["select id from fennec.deal where title like 'abc\\'", /single backslash/],
      ["select id from fennec.deal where title like '\\\\\\'", /single backslash/],
      ["select id from fennec.deal for update", /./],
      ["select id from fennec.deal limit 1e9", /not a number/],
      ["select id from fennec.deal where idle_days in (1, null)", /nothing equals null/],
      ["select id from fennec.deal where won_at > days_ago(99999999)", /at most/],
      ["select id from fennec.deal where won_at > month_start(9999)", /too far/],
      [deep("(", ")", 20_000), /deep/],
      [deep("not ", "", 12_000), /deep/],
      [`select ${"day(".repeat(12_000)}won_at from fennec.deal`, /deep/],
      [`select id from fennec.deal where idle_days in (${Array.from({ length: 1_001 }, (_, i) => i).join(",")})`, /at most 1,000/],
      [`select id from fennec.deal where title = '${"x".repeat(60_000)}'`, /longer than/],
      ["select id from fennec.deal" + " d".repeat(3), /expected/],
      [`select a.id from fennec.deal a ${Array.from({ length: 6 }, (_, i) => `join fennec.task t${i} on t${i}.deal_id = a.id`).join(" ")}`, /at most 5 record types/],
      [`select ${Array.from({ length: 41 }, (_, i) => `title as t${i}`).join(", ")} from fennec.deal`, /at most 40/],
      [`select id from fennec.deal where ${Array.from({ length: 201 }, () => "owner_id = 'x'").join(" or ")}`, /at most 200 comparisons/],
      ["", /There is no query/],
    ];
    for (const [text, why] of hostile) expect(refusal(text), text.slice(0, 80)).toMatch(why);
    // What does run holds the agent's words as parameters only.
    const nasty = `'; drop table deals; -- "x" \u202e 💥`;
    const q = where(`title = '${nasty.replace(/'/g, "''")}' or title like '100\\%%' or id = me()`);
    expect(q.params.slice(1, -2)).toEqual([nasty, "100\\%%", "usr_ada"]);
    expect(q.sql).not.toContain("drop");
    expect(compiled(`select id as "o0", title as "id_2" from fennec.deal limit 5000`)).toMatchObject({ take: 1000 });
    // Forty long texts of a thousand rows are a little of each.
    expect(compiled(`select ${Array.from({ length: 40 }, (_, i) => `title as t${i}`).join(", ")} from fennec.deal limit 1000`).clip).toBe(200);
  });
});

describe("the tool core", () => {
  function product(parked: string[] = [], rows: Array<Record<string, unknown>> = [{ o0: "a", o1: "12" }], code = "tool_disabled") {
    const audit: Array<{ tool: string; status: McpCallStatus; errorCode: string | null }> = [];
    let ran = 0;
    const options: McpServerOptions<Ctx, McpToolDef> = {
      serverInfo: { name: "t", title: "t", version: "1" },
      query: createQueryEngine<Ctx>({ types: [deal, task], clock: () => CLOCK, execute: async () => (ran++, rows) }),
      hooks: {
        audit: ({ tool, status, errorCode, ...rest }) => {
          expect(JSON.stringify(rest)).not.toContain("SECRET");
          audit.push({ tool, status, errorCode });
        },
        checkRefusal: async ({ tool }) => (parked.includes(tool) ? code : null),
      },
    };
    const send = async (method: string, params: object = {}) => (await handleToolRequest({ method, params }, { person: "ada" }, [], options)) as { result?: any; error?: { code: string } };
    return { audit, send, ran: () => ran };
  }
  const both = "select d.title, d.idle_days from fennec.deal d where d.title = 'SECRET' and exists (select 1 from fennec.task t where t.deal_id = d.id)";

  it("checks and records each record type a query names, and one that is off stops the whole query", async () => {
    const on = product();
    expect((await on.send("query/run", { sql: both })).result.structuredContent).toEqual({ columns: ["title", "idle_days"], rows: [["a", 12]], more: null, notes: [expect.stringContaining("external parties")] });
    expect(on.audit).toEqual([{ tool: "query.deal", status: "succeeded", errorCode: null }, { tool: "query.task", status: "succeeded", errorCode: null }]);

    const off = product(["query.task"]);
    expect((await off.send("query/run", { sql: both })).result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("query.task refused: tool_disabled") }] });
    expect(off.ran()).toBe(0);
    expect(off.audit).toEqual([{ tool: "query.deal", status: "failed", errorCode: "not_run" }, { tool: "query.task", status: "refused", errorCode: "tool_disabled" }]);

    const wrong = await on.send("query/run", { sql: "select nope from fennec.deal" });
    expect(wrong.result).toMatchObject({ isError: true, structuredContent: { code: "invalid" } });
    expect(on.audit.at(-1)).toEqual({ tool: "query.deal", status: "failed", errorCode: "tool_error" });
  });

  it("is off while a tool that shows the same records is switched off, but not while that tool's cap is spent", async () => {
    const off = product(["get_deal"]);
    expect((await off.send("query/run", { sql: "select idle_days from fennec.deal" })).result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/query\.deal refused: tool_disabled.*get_deal is switched off/) }] });
    expect(off.ran()).toBe(0);
    expect(off.audit).toEqual([{ tool: "query.deal", status: "refused", errorCode: "tool_disabled" }]);
    expect((await off.send("query/run", { sql: "select id from fennec.task" })).result.isError).toBeUndefined();
    const capped = product(["get_deal"], undefined, "tool_call_limit_exceeded");
    expect((await capped.send("query/run", { sql: "select idle_days from fennec.deal" })).result.isError).toBeUndefined();
  });

  it("answers after a query is recorded, so that the next one is counted", async () => {
    let recorded = 0;
    const options: McpServerOptions<Ctx, McpToolDef> = {
      serverInfo: { name: "t", title: "t", version: "1" },
      query: createQueryEngine<Ctx>({ types: [deal], clock: () => CLOCK, execute: async () => [] }),
      hooks: { audit: () => new Promise<void>((done) => setTimeout(() => done(void recorded++), 20)) },
    };
    await handleToolRequest({ method: "query/run", params: { sql: "select id from fennec.deal" } }, { person: "ada" }, [], options);
    expect(recorded).toBe(1);
  });

  it("runs one query a person, lets the next wait a little, and leaves room for everybody else", async () => {
    const turn = createTurns(60);
    const ran: string[] = [];
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    const slow = (name: string) => () => (ran.push(name), held);
    const first = turn("ada", slow("ada 1"));
    const waiting = [turn("ada", slow("ada 2")), turn("ada", slow("ada 3"))].map((q) => q.catch((e: Error) => e.message));
    await expect(turn("ada", slow("ada 4"))).rejects.toThrow(/Another query of yours is still running/);
    // Bob does not wait for Ada.
    expect(await turn("bob", async () => (ran.push("bob"), 1))).toBe(1);
    expect(await Promise.all(waiting)).toEqual([expect.stringMatching(/still running/), expect.stringMatching(/still running/)]);
    release();
    await first;
    // What gave up waiting never runs; what waited in time does.
    const again = turn("ada", () => new Promise((done) => setTimeout(done, 20)));
    await turn("ada", async () => ran.push("ada 5"));
    await again;
    expect(ran).toEqual(["ada 1", "bob", "ada 5"]);

    // The same through an engine: a dozen slow queries of one person hold one connection.
    let free = () => {};
    const stuck = new Promise<void>((done) => (free = done));
    let open = 0;
    const engine = createQueryEngine<Ctx>({ types: [deal], clock: ({ person }) => ({ ...CLOCK, me: person }), execute: async (s) => (JSON.stringify(new PgDialect().sqlToQuery(s).params).includes("ada") && (open++, await stuck), []) });
    const q = parseQuery("select id from fennec.deal");
    const dozen = Array.from({ length: 12 }, () => engine.run({ person: "ada" }, q).then(() => "ran", () => "refused"));
    expect((await engine.run({ person: "bob" }, q)).rows).toEqual([]);
    expect(open).toBe(1);
    free();
    expect((await Promise.all(dozen)).filter((r) => r === "ran")).toHaveLength(3);
  });

  it("says when an answer is not all of it", async () => {
    const many = product([], Array.from({ length: 201 }, () => ({ o0: "x".repeat(2_001) })));
    const answer = (await many.send("query/run", { sql: "select title from fennec.deal" })).result.structuredContent;
    expect([answer.rows.length, answer.more, answer.notes.at(-1)]).toEqual([200, "rows", "title: cut at 2,000 characters where longer."]);
    expect((await many.send("query/run", { sql: "select title from fennec.deal limit 5" })).result.structuredContent).toMatchObject({ more: "limit" });
  });

  it("has no queries for a product that declares no record type", async () => {
    const options: McpServerOptions<Ctx, McpToolDef> = { serverInfo: { name: "t", title: "t", version: "1" } };
    expect(await handleToolRequest({ method: "query/describe" }, { person: "ada" }, [], options)).toEqual({ result: { types: [] } });
    expect(await handleToolRequest({ method: "query/run", params: { sql: both } }, { person: "ada" }, [], options)).toMatchObject({ error: { code: "unknown_method" } });
  });
});
