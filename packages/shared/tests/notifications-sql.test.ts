import { describe, expect, it } from "vitest";
import type { TopicSpec } from "../src/notifications/core.ts";
import { createSqlNotificationStore, createSqlPreferenceStore } from "../src/notifications/sql.ts";

/**
 * The raw postgres.js adapter (`sql.ts`, Arctic's) without a database: a fake `sql` that renders each query to text
 * and parameters, so the scoping that keeps one person out of another's feed is pinned where no Postgres runs.
 * `notifications-adapters.int.test.ts` runs the same verbs on a real Postgres against the Drizzle adapter.
 */

type Frag = { strings: readonly string[]; values: unknown[] };
type Helper = { ident?: string; rows?: Array<Record<string, unknown>>; cols?: string[] };

function fakeSql(answer: (text: string) => unknown[] = () => []) {
  const queries: Array<{ text: string; params: unknown[] }> = [];
  const render = (f: Frag, params: unknown[]): string =>
    f.strings.reduce((out, s, i) => {
      if (i === f.values.length) return out + s;
      const v = f.values[i];
      if (v && typeof v === "object" && "strings" in (v as object)) return out + s + render(v as Frag, params);
      if (v && typeof v === "object" && ("ident" in (v as object) || "rows" in (v as object))) {
        const h = v as Helper;
        if (h.ident) return `${out}${s}"${h.ident}"`;
        const tuples = h.rows!.map((r) => `(${h.cols!.map((c) => (params.push(r[c]), `$${params.length}`)).join(", ")})`);
        return `${out}${s}(${h.cols!.map((c) => `"${c}"`).join(", ")}) values ${tuples.join(", ")}`;
      }
      params.push(v);
      return `${out}${s}$${params.length}`;
    }, "");
  const sql = (first: unknown, ...rest: unknown[]) => {
    if (Array.isArray(first) && "raw" in (first as object)) {
      const frag: Frag & PromiseLike<unknown[]> = {
        strings: first as readonly string[],
        values: rest,
        then(resolve, reject) {
          const params: unknown[] = [];
          const text = render(frag, params).replace(/\s+/g, " ").trim();
          queries.push({ text, params });
          return Promise.resolve(answer(text)).then(resolve, reject);
        },
      };
      return frag;
    }
    if (typeof first === "string") return { ident: first } satisfies Helper;
    return { rows: first as Array<Record<string, unknown>>, cols: rest[0] as string[] } satisfies Helper;
  };
  return { sql, queries };
}

const feed = createSqlNotificationStore({ table: "notifications" });

describe("createSqlNotificationStore", () => {
  it("lists one person's rows, newest first at millisecond precision, paged by the cursor", async () => {
    const f = fakeSql();
    await feed.list(f.sql, "u1", { limit: 20, before: { createdAt: "2026-11-01T00:00:00.000Z", id: "n9" } });
    const [q] = f.queries;
    expect(q!.text).toContain(`from "notifications" where "user_id" = $1`);
    expect(q!.text).toContain(`order by date_trunc('milliseconds', "created_at") desc, "id" desc limit $`);
    expect(q!.params).toEqual(["u1", "2026-11-01T00:00:00.000Z", "n9", 20]);
  });

  it("marks and clears only the caller's own rows, and an empty id list touches nothing", async () => {
    const f = fakeSql(() => [{ id: "n1" }]);
    expect(await feed.markRead(f.sql, "u1", [])).toBe(0);
    expect(await feed.clear(f.sql, "u1", [])).toBe(0);
    expect(f.queries).toEqual([]);
    expect(await feed.markRead(f.sql, "u1", ["n1", "n2"])).toBe(1);
    expect(f.queries[0]!.text).toMatch(/update "notifications" set "read_at" = now\(\) where "user_id" = \$1 and "read_at" is null and "id" = any\(\$2\)/);
    expect(f.queries[0]!.params).toEqual(["u1", ["n1", "n2"]]);
    await feed.clear(f.sql, "u1");
    expect(f.queries[1]!.text).toBe(`delete from "notifications" where "user_id" = $1 returning "id"`);
  });

  it("writes every column any row names, the missing ones as null", async () => {
    const f = fakeSql((t) => (t.startsWith("insert") ? [{ id: "a" }, { id: "b" }] : []));
    const rows = await feed.write(f.sql, [{ id: "a", user_id: "u1", detail: "x" }, { id: "b", user_id: "u2" }]);
    expect(rows).toHaveLength(2);
    expect(f.queries[0]!.text).toContain(`("id", "user_id", "detail") values ($1, $2, $3), ($4, $5, $6) returning *`);
    expect(f.queries[0]!.params).toEqual(["a", "u1", "x", "b", "u2", null]);
    expect(await feed.write(f.sql, [])).toEqual([]);
  });

  it("sweeps in batches until a batch comes back short", async () => {
    let takes = 0;
    const f = fakeSql((t) => (t.startsWith("select") ? (++takes === 1 ? [{ id: "a" }, { id: "b" }] : [{ id: "c" }]) : [{ id: "x" }]));
    expect(await feed.sweep(f.sql, { olderThan: new Date(0), batch: 2 })).toBe(2);
    expect(f.queries.filter((q) => q.text.startsWith("select"))).toHaveLength(2);
  });
});

describe("createSqlPreferenceStore", () => {
  const topic: TopicSpec = { id: "bot", label: "The notetaker", offers: ["now", "off"], defaults: { inbox: true, email: "off" } };
  const prefs = createSqlPreferenceStore({ table: "notification_preferences" });

  it("upserts on (user, topic), keeping the half of the choice that did not change", async () => {
    const f = fakeSql((t) => (t.startsWith("select") ? [{ userId: "u1", topic: "bot", inbox: true, email: "now" }] : []));
    await prefs.apply(f.sql, "u1", [topic], { email: {}, inbox: { bot: false } });
    const upsert = f.queries.find((q) => q.text.startsWith("insert"))!;
    expect(upsert.text).toContain(`on conflict ("user_id", "topic") do update set "inbox" = excluded."inbox"`);
    expect(upsert.params).toEqual(["u1", "bot", false, "now"]);
  });

  it("answers a fan-out in one query, defaults for people with no row", async () => {
    const f = fakeSql(() => []);
    const wants = await prefs.wants(f.sql, ["u1", "u2"], topic);
    expect(f.queries).toHaveLength(1);
    expect(f.queries[0]!.params).toEqual([["u1", "u2"], "bot"]);
    expect(wants.get("u2")).toEqual({ inbox: true, email: "off", own: false });
  });
});
