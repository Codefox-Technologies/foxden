import { drizzle } from "drizzle-orm/postgres-js";
import { boolean, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NotificationStore, PreferenceStore, TopicSpec } from "../src/notifications/core.ts";
import { createPreferenceStore } from "../src/notifications/preferences.ts";
import { createSqlNotificationStore, createSqlPreferenceStore } from "../src/notifications/sql.ts";
import { createNotificationStore } from "../src/notifications/store.ts";
import { assertIntegrationDatabase } from "../src/testing/db-guard.ts";

/**
 * One scenario, both adapters: the Drizzle store (`store.ts`, `preferences.ts`) and the raw postgres.js store
 * (`sql.ts`, Arctic's) run the same verbs against the same tables on a real Postgres, and must answer alike. This is
 * what lets a bell read one wire whichever adapter wrote it. Needs `TEST_DATABASE_URL` naming a disposable database
 * marked test (e.g. `postgres://postgres:postgres@localhost:5432/notifications_test`); it creates and drops its own
 * two tables, `ntf_adapter_*`.
 */
const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) console.warn("notifications-adapters.int.test.ts skipped: set TEST_DATABASE_URL to a disposable Postgres to run it");

const FEED = "ntf_adapter_feed";
const PREFS = "ntf_adapter_prefs";

const feedTable = pgTable(FEED, {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  kind: text("kind").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
const prefsTable = pgTable(
  PREFS,
  {
    userId: text("user_id").notNull(),
    topic: text("topic").notNull(),
    inbox: boolean("inbox").notNull(),
    emailWhen: text("email_when").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.topic] })],
);

const shared: TopicSpec = { id: "shared", label: "Shared with you", offers: ["now", "off"], defaults: { inbox: true, email: "off" } };
const bot: TopicSpec = { id: "bot", label: "The notetaker", offers: ["now", "off"], defaults: { inbox: true, email: "off" } };

type Adapter = {
  name: string;
  feed: NotificationStore<Record<string, unknown>>;
  prefs: PreferenceStore;
  conn: () => unknown;
  /** A row as each adapter's `write` takes it: Drizzle property names, or column names. */
  row: (id: string, user: string, at: string) => Record<string, unknown>;
};

describe.skipIf(!rawUrl)("the Drizzle and raw SQL notification adapters agree", () => {
  let sql: postgres.Sql;
  // Drizzle's postgres-js driver rewrites its client's date parsers and serializers, so it gets a client of its own.
  let forDrizzle: postgres.Sql;
  let adapters: Adapter[];

  beforeAll(async () => {
    const url = assertIntegrationDatabase({ NODE_ENV: "test", TEST_DATABASE_URL: rawUrl, CI: process.env.CI });
    sql = postgres(url, { max: 2, onnotice: () => {} });
    forDrizzle = postgres(url, { max: 2, onnotice: () => {} });
    await sql.unsafe(`
      drop table if exists ${FEED}; drop table if exists ${PREFS};
      create table ${FEED} (id text primary key, user_id text not null, kind text not null, read_at timestamptz, created_at timestamptz not null default now());
      create table ${PREFS} (user_id text not null, topic text not null, inbox boolean not null, email_when text not null,
        updated_at timestamptz not null default now(), primary key (user_id, topic));`);
    const db = drizzle(forDrizzle);
    adapters = [
      {
        name: "drizzle",
        feed: createNotificationStore({ table: feedTable }) as NotificationStore<Record<string, unknown>>,
        prefs: createPreferenceStore({ table: prefsTable }),
        conn: () => db,
        row: (id, user, at) => ({ id, userId: user, kind: "k", createdAt: new Date(at) }),
      },
      {
        name: "sql",
        feed: createSqlNotificationStore({ table: FEED }),
        prefs: createSqlPreferenceStore({ table: PREFS }),
        conn: () => sql,
        row: (id, user, at) => ({ id, user_id: user, kind: "k", created_at: new Date(at) }),
      },
    ];
  });

  afterAll(async () => {
    if (!sql) return;
    await sql.unsafe(`drop table if exists ${FEED}; drop table if exists ${PREFS};`);
    await Promise.all([sql.end(), forDrizzle.end()]);
  });

  /** Runs the scenario on one adapter from empty tables and returns what each verb answered. */
  async function scenario(a: Adapter) {
    await sql.unsafe(`truncate ${FEED}; truncate ${PREFS};`);
    const db = a.conn();
    const written = await a.feed.write(db, [
      a.row("n1", "u1", "2026-11-01T10:00:00.000Z"),
      a.row("n2", "u1", "2026-11-02T10:00:00.000Z"),
      a.row("n3", "u1", "2026-11-03T10:00:00.000Z"),
      a.row("n4", "u2", "2026-11-03T10:00:00.000Z"),
    ]);
    const ids = (rows: Array<Record<string, unknown>>) => rows.map((r) => r.id);
    const first = ids(await a.feed.list(db, "u1"));
    const page = ids(await a.feed.list(db, "u1", { limit: 1, before: { createdAt: "2026-11-03T10:00:00.000Z", id: "n3" } }));
    const unread = await a.feed.unreadCount(db, "u1");
    const noneMarked = await a.feed.markRead(db, "u1", []);
    const othersMarked = await a.feed.markRead(db, "u1", ["n4"]);
    const marked = await a.feed.markRead(db, "u1", ["n3"]);
    const unreadOnly = ids(await a.feed.list(db, "u1", { unreadOnly: true }));
    const allMarked = await a.feed.markRead(db, "u1");
    const othersCleared = await a.feed.clear(db, "u2", ["n1"]);
    const cleared = await a.feed.clear(db, "u1", ["n1"]);
    const swept = await a.feed.sweep(db, { olderThan: new Date("2026-11-03T00:00:00.000Z"), batch: 1 });
    const left = ids(await a.feed.list(db, "u1")).concat(ids(await a.feed.list(db, "u2")));
    const wiped = await a.feed.clear(db, "u1");

    const before = await a.prefs.preferencesOf(db, "u1", [shared, bot], { mail: false });
    await a.prefs.apply(db, "u1", [shared, bot], { email: {}, inbox: { shared: false } });
    await a.prefs.apply(db, "u1", [shared, bot], { email: { shared: "now" }, inbox: {} });
    const after = await a.prefs.preferencesOf(db, "u1", [shared, bot], { mail: false });
    const wants = [...(await a.prefs.wants(db, ["u1", "u2"], shared)).entries()];

    return { written: written.length, first, page, unread, noneMarked, othersMarked, marked, unreadOnly, allMarked, othersCleared, cleared, swept, left, wiped, before, after, wants };
  }

  it("answers every verb alike", async () => {
    const [drizzleRun, sqlRun] = [await scenario(adapters[0]!), await scenario(adapters[1]!)];
    expect(sqlRun).toEqual(drizzleRun);
    // And what they agree on is right.
    expect(sqlRun).toMatchObject({
      written: 4,
      first: ["n3", "n2", "n1"],
      page: ["n2"],
      unread: 3,
      noneMarked: 0,
      othersMarked: 0,
      marked: 1,
      unreadOnly: ["n2", "n1"],
      allMarked: 2,
      othersCleared: 0,
      cleared: 1,
      swept: 1,
      left: ["n3", "n4"],
      wiped: 1,
    });
    expect(sqlRun.after.topics[0]).toMatchObject({ id: "shared", inbox: false, email: "now", own: true });
    expect(sqlRun.after.topics[1]).toMatchObject({ id: "bot", inbox: true, own: false });
    expect(sqlRun.wants).toEqual([
      ["u1", { inbox: false, email: "now", own: true }],
      ["u2", { inbox: true, email: "off", own: false }],
    ]);
  });
});
