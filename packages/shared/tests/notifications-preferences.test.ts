import { boolean, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { createPreferenceStore, type TopicSpec } from "../src/notifications/preferences.ts";

const prefs = pgTable(
  "notification_preferences",
  {
    userId: text("user_id").notNull(),
    topic: text("topic").notNull(),
    inbox: boolean("inbox").notNull(),
    emailWhen: text("email_when").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.topic] })],
);

const dialect = new PgDialect();
const render = (q: unknown) => dialect.sqlToQuery(q as never);

function fakeDb(rows: unknown[] = []) {
  const calls: Array<{ kind: string; where?: { sql: string; params: unknown[] }; values?: unknown; conflict?: unknown }> = [];
  const chain = (kind: string) => {
    const call: (typeof calls)[number] = { kind };
    calls.push(call);
    const self: Record<string, unknown> = {};
    self.from = () => self;
    self.where = (w: unknown) => ((call.where = render(w)), self);
    self.values = (v: unknown) => ((call.values = v), self);
    self.onConflictDoUpdate = (c: unknown) => ((call.conflict = c), self);
    self.then = (resolve: (v: unknown) => unknown) => resolve(kind === "select" ? rows : []);
    return self;
  };
  return { calls, db: { select: () => chain("select"), insert: () => chain("insert") } };
}

const signed: TopicSpec = { id: "signed", label: "Signed", offers: ["now", "off"], defaults: { inbox: true, email: "now" } };
const security: TopicSpec = { id: "security", label: "Security", offers: ["now", "off"], defaults: { inbox: true, email: "now" }, inboxChoice: false };
const store = createPreferenceStore({ table: prefs });

describe("createPreferenceStore", () => {
  it("reads only the person's own rows and falls back to each topic's default", async () => {
    const f = fakeDb([{ userId: "u1", topic: "signed", inbox: false, email: "off" }]);
    const choices = await store.choicesOf(f.db, "u1", [signed, security]);
    expect(choices).toEqual({ signed: { inbox: false, email: "off", own: true }, security: { inbox: true, email: "now", own: false } });
    expect(f.calls[0]!.where!.params).toEqual(["u1"]);
  });

  it("never lets a stored row turn off a feed the product keeps on, nor pick a choice the topic does not offer", async () => {
    const f = fakeDb([{ userId: "u1", topic: "security", inbox: false, email: "digest" }]);
    expect((await store.choicesOf(f.db, "u1", [security])).security).toEqual({ inbox: true, email: "now", own: true });
  });

  it("puts the inbox switch on the wire only where the person can turn it off", async () => {
    const wire = await store.preferencesOf(fakeDb().db, "u1", [signed, security], { mail: true });
    expect(wire.topics[0]).toMatchObject({ id: "signed", inbox: true });
    expect("inbox" in wire.topics[1]!).toBe(false);
  });

  it("upserts each changed topic for this person, keeping the half that did not change", async () => {
    const f = fakeDb([{ userId: "u1", topic: "signed", inbox: false, email: "now" }]);
    await store.apply(f.db, "u1", [signed], { email: { signed: "off" }, inbox: {} });
    const insert = f.calls.find((c) => c.kind === "insert")!;
    expect(insert.values).toMatchObject([{ userId: "u1", topic: "signed", inbox: false, emailWhen: "off" }]);
    expect(insert.conflict).toBeDefined();
  });

  it("an empty change writes nothing", async () => {
    const f = fakeDb();
    await store.apply(f.db, "u1", [signed], { email: {}, inbox: {} });
    expect(f.calls).toEqual([]);
  });

  it("answers a fan-out for many people in one query, defaults for those with no row", async () => {
    const f = fakeDb([{ userId: "u2", topic: "signed", inbox: true, email: "off" }]);
    const wants = await store.wants(f.db, ["u1", "u2"], signed);
    expect(f.calls).toHaveLength(1);
    expect(wants.get("u1")).toEqual({ inbox: true, email: "now", own: false });
    expect(wants.get("u2")).toEqual({ inbox: true, email: "off", own: true });
  });
});
