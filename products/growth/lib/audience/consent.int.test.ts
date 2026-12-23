import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { closeOwner, resetDb } from "@/lib/test/db";
import { closeDb, getDb } from "@/lib/db/client";
import { consentEvents, contacts, subscriptions, topics, users, type ConsentBasis, type SubscriptionState } from "@/lib/db/schema";
import type { User } from "@/lib/auth/session";
import { changeSubscriptions, mailableFor, recordConsent, stateOf, type ConsentChange } from "./consent";
import { addSuppression, removeSuppression, suppressAddresses } from "./suppressions";
import { REFUSE } from "./words";

let manager: User;
let member: User;
let agent: User;

const CONTACTS = ["con_a", "con_b", "con_c", "con_d", "con_e", "con_f"];
const TOPICS = [
  { id: "top_newsletter", rule: "subscribed" },
  { id: "top_customers", rule: "customers" },
  { id: "top_notices", rule: "not_unsubscribed" },
] as const;

beforeEach(async () => {
  await resetDb();
  const db = getDb();
  [manager, member, agent] = await db
    .insert(users)
    .values([
      { id: "usr_manager", email: "manager@growth.test", name: "Manager", role: "admin" },
      { id: "usr_member", email: "member@growth.test", name: "Member", role: "member" },
      { id: "usr_agent", email: "agent@agents.growth.test", name: "Agent", role: "member", kind: "agent" },
    ])
    .returning();
  await db.insert(topics).values([
    { id: "top_customers", name: "Offers", audienceRule: "customers" },
    { id: "top_notices", name: "Service notices", audienceRule: "not_unsubscribed" },
  ]);
  await db.insert(contacts).values(CONTACTS.map((id) => ({ id, email: `${id}@example.test`, normalizedEmail: `${id}@example.test`, source: "added" as const })));
});
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

async function replayed(): Promise<Map<string, { state: SubscriptionState; basis: ConsentBasis; eventId: string }>> {
  const rows = (await getDb().execute(sql`
    SELECT DISTINCT ON (contact_id, topic_id) contact_id, topic_id, kind, basis, id
    FROM consent_events ORDER BY contact_id, topic_id, seq DESC`)) as unknown as Array<{
    contact_id: string;
    topic_id: string;
    kind: "subscribed" | "unsubscribed" | "confirmed" | "pending";
    basis: ConsentBasis;
    id: string;
  }>;
  return new Map(rows.map((r) => [`${r.contact_id}|${r.topic_id}`, { state: stateOf(r.kind), basis: r.basis, eventId: r.id }]));
}

async function derived() {
  const rows = await getDb().select().from(subscriptions);
  return new Map(rows.map((r) => [`${r.contactId}|${r.topicId}`, { state: r.state, basis: r.basis, eventId: r.eventId }]));
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe("(a) consent: the derived state is always a replay of the events", () => {
  it.each([11, 29, 2026])("random sequences of subscribe and unsubscribe (seed %i)", async (seed) => {
    const db = getDb();
    const next = rng(seed);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!;
    const model = new Map<string, { state: SubscriptionState; basis: ConsentBasis }>();
    let expectedEvents = 0;

    for (let step = 0; step < 60; step++) {
      const topic = pick(TOPICS).id;
      const who = CONTACTS.filter(() => next() < 0.45);
      const ids = who.length ? who : [pick(CONTACTS)];
      const roll = next();
      const to: "subscribed" | "unsubscribed" = roll < 0.55 ? "subscribed" : "unsubscribed";
      const basis: ConsentBasis = to === "unsubscribed" ? "consent" : next() < 0.3 ? "customer" : "consent";
      const by = pick([manager, member, agent]);
      let changes = 0;
      const onlyIfNew = roll > 0.9;
      for (const id of ids) {
        const key = `${id}|${topic}`;
        const now = model.get(key);
        if (onlyIfNew && now) continue;
        if (now && now.state === to && now.basis === basis) continue;
        model.set(key, { state: to, basis });
        changes++;
      }
      if (onlyIfNew) {
        const change = (contactId: string): ConsentChange => ({ contactId, topicId: topic, kind: to, basis, source: "import", onlyIfNew: true });
        const recorded = await db.transaction((tx) => recordConsent(tx, ids.map(change)));
        expect(recorded.length).toBe(changes);
      } else {
        const done = await changeSubscriptions(db, by, { via: "screen", contactIds: ids, topicId: topic, to, basis, note: next() < 0.5 ? "Asked at the stand" : null });
        expect(done).toEqual({ changed: changes, unchanged: ids.length - changes, missing: [], left: { theirOwn: 0, confirming: 0 }, note: null });
      }
      expectedEvents += changes;

      const [events, replay, state] = await Promise.all([db.$count(consentEvents), replayed(), derived()]);
      expect(events, `seed ${seed}, step ${step}: one event per change`).toBe(expectedEvents);
      expect(state, `seed ${seed}, step ${step}: subscriptions = replay(consent_events)`).toEqual(replay);
      expect(new Map([...state].map(([k, v]) => [k, { state: v.state, basis: v.basis }])), `seed ${seed}, step ${step}: the model`).toEqual(model);
    }
  });

  it("a batch that names the same contact twice records each change in order, and the last one is the state", async () => {
    const db = getDb();
    const change = (kind: "subscribed" | "unsubscribed"): ConsentChange => ({ contactId: "con_a", topicId: "top_newsletter", kind, basis: "consent", source: "member" });
    const recorded = await db.transaction((tx) => recordConsent(tx, [change("subscribed"), change("unsubscribed"), change("unsubscribed"), change("subscribed")]));
    expect(recorded.map((r) => r.kind)).toEqual(["subscribed", "unsubscribed", "subscribed"]);
    expect(await derived()).toEqual(await replayed());
    expect([...(await derived()).values()].map((v) => v.state)).toEqual(["subscribed"]);
  });

  it("the runtime login can append to the record but never rewrite or delete it", async () => {
    // Only meaningful as growth_app (the suite's second run); the owner may do anything.
    const asApp = /growth_app/.test(process.env.DATABASE_URL ?? "");
    await changeSubscriptions(getDb(), member, { via: "screen", contactIds: ["con_a"], topicId: "top_newsletter", to: "subscribed" });
    const update = getDb().execute(sql`UPDATE consent_events SET kind = 'unsubscribed'`);
    const remove = getDb().execute(sql`DELETE FROM consent_events`);
    if (asApp) {
      // 42501: insufficient_privilege (drizzle wraps the driver's error as its cause).
      await expect(update).rejects.toMatchObject({ cause: expect.objectContaining({ code: "42501" }) });
      await expect(remove).rejects.toMatchObject({ cause: expect.objectContaining({ code: "42501" }) });
    } else {
      await update.catch(() => {});
      await remove.catch(() => {});
    }
  });

  it("an unknown or archived topic is refused in words, and nothing is recorded", async () => {
    const db = getDb();
    expect(await changeSubscriptions(db, member, { via: "screen", contactIds: ["con_a"], topicId: "top_nope", to: "subscribed" })).toEqual({
      error: "No topic has that id: list_topics, or the Topics page, names them.",
    });
    await db.update(topics).set({ archivedAt: new Date() }).where(sql`id = 'top_notices'`);
    expect(await changeSubscriptions(db, member, { via: "screen", contactIds: ["con_a"], topicId: "top_notices", to: "subscribed" })).toEqual({
      error: "Service notices is archived: nobody can subscribe to it or leave it now.",
    });
    expect(await db.$count(consentEvents)).toBe(0);
  });
});

describe("(b) suppression wins", () => {
  it("a suppressed address is not mailable on any topic, under any rule, whatever its subscriptions say", async () => {
    const db = getDb();
    for (const t of TOPICS) {
      await changeSubscriptions(db, member, { via: "screen", contactIds: CONTACTS, topicId: t.id, to: "subscribed", basis: "consent" });
    }
    for (const t of TOPICS) {
      for (const [, m] of await mailableFor(db, t.id, CONTACTS)) expect(m).toEqual({ mailable: true, why: null, suppression: null });
    }
    await db.transaction((tx) =>
      suppressAddresses(tx, [
        { normalizedEmail: "con_a@example.test", reason: "unsubscribed", source: "import" },
        { normalizedEmail: "con_b@example.test", reason: "bounced", source: "provider" },
        { normalizedEmail: "con_c@example.test", reason: "complained", source: "provider" },
        { normalizedEmail: "con_d@example.test", reason: "manual", source: "member" },
      ]),
    );
    for (const t of TOPICS) {
      const m = await mailableFor(db, t.id, CONTACTS);
      for (const [id, reason] of [
        ["con_a", "unsubscribed"],
        ["con_b", "bounced"],
        ["con_c", "complained"],
        ["con_d", "manual"],
      ] as const) {
        expect(m.get(id), `${id} on ${t.id}`).toEqual({ mailable: false, why: "suppressed", suppression: reason });
      }
      expect(m.get("con_e")).toEqual({ mailable: true, why: null, suppression: null });
    }
  });

  it("without a suppression, the topic's rule reads the state: who asked, who is a customer, who never left", async () => {
    const db = getDb();
    await changeSubscriptions(db, member, { via: "screen", contactIds: ["con_a"], topicId: "top_newsletter", to: "subscribed", basis: "customer" });
    await changeSubscriptions(db, member, { via: "screen", contactIds: ["con_a"], topicId: "top_customers", to: "subscribed", basis: "customer" });
    await changeSubscriptions(db, member, { via: "screen", contactIds: ["con_b"], topicId: "top_notices", to: "unsubscribed" });
    expect((await mailableFor(db, "top_newsletter", ["con_a", "con_c"])).get("con_a")).toMatchObject({ mailable: false, why: "basis" });
    expect((await mailableFor(db, "top_newsletter", ["con_c"])).get("con_c")).toMatchObject({ mailable: false, why: "not_subscribed" });
    expect((await mailableFor(db, "top_customers", ["con_a"])).get("con_a")).toMatchObject({ mailable: true });
    expect((await mailableFor(db, "top_notices", ["con_b", "con_c"])).get("con_b")).toMatchObject({ mailable: false, why: "unsubscribed" });
    expect((await mailableFor(db, "top_notices", ["con_c"])).get("con_c")).toMatchObject({ mailable: true });
    await db.update(contacts).set({ archivedAt: new Date() }).where(sql`id = 'con_c'`);
    expect((await mailableFor(db, "top_notices", ["con_c"])).get("con_c")).toMatchObject({ mailable: false, why: "archived" });
  });

  it("an agent cannot lift a bounce or a complaint; a person who can manage may; a member may lift nothing", async () => {
    const db = getDb();
    await db.transaction((tx) =>
      suppressAddresses(tx, [
        { normalizedEmail: "bounced@example.test", reason: "bounced", source: "provider" },
        { normalizedEmail: "complained@example.test", reason: "complained", source: "provider" },
      ]),
    );
    expect(await addSuppression(db, agent, { email: "Manual@Example.test", note: "Asked us by phone" })).toEqual({ email: "manual@example.test", added: true, reason: "manual" });
    expect(await removeSuppression(db, agent, "bounced@example.test", "screen")).toEqual({ error: REFUSE.agentUnsuppress });
    expect(await removeSuppression(db, agent, "manual@example.test", "screen")).toEqual({ error: REFUSE.unsuppress });
    const agentAsManager = { ...agent, role: "admin" as const };
    expect(await removeSuppression(db, agentAsManager, "bounced@example.test", "screen")).toEqual({ error: REFUSE.agentUnsuppress });
    expect(await removeSuppression(db, agentAsManager, "complained@example.test", "screen")).toEqual({ error: REFUSE.agentUnsuppress });
    expect(await removeSuppression(db, member, "manual@example.test", "screen")).toEqual({ error: REFUSE.unsuppress });
    expect(await removeSuppression(db, manager, "bounced@example.test", "screen")).toEqual({ email: "bounced@example.test", removed: true });
    expect(await removeSuppression(db, manager, "bounced@example.test", "screen")).toEqual({ email: "bounced@example.test", removed: false });
    expect(await removeSuppression(db, agentAsManager, "manual@example.test", "screen")).toEqual({ email: "manual@example.test", removed: true });
    expect(await addSuppression(db, member, { email: "bounced@example.test" })).toMatchObject({ added: true, reason: "manual" });
    expect(await addSuppression(db, member, { email: "bounced@example.test" })).toMatchObject({ added: false, reason: "manual" });
  });
});

describe("a subscribe never undoes what the contact chose", () => {
  it("leaves a reader who unsubscribed themselves and a contact waiting to confirm, counts each and says why", async () => {
    const db = getDb();
    await db.transaction((tx) =>
      recordConsent(tx, [
        { contactId: "con_a", topicId: "top_newsletter", kind: "subscribed", basis: "consent", source: "import" },
        { contactId: "con_a", topicId: "top_newsletter", kind: "unsubscribed", basis: "consent", source: "contact", evidence: { campaign_id: "cmp_x", via: "page" } },
        { contactId: "con_b", topicId: "top_newsletter", kind: "pending", basis: "consent", source: "form" },
      ]),
    );
    await changeSubscriptions(db, member, { via: "screen", contactIds: ["con_c"], topicId: "top_newsletter", to: "unsubscribed" });
    for (const by of [member, agent, manager]) {
      const done = await changeSubscriptions(db, by, { via: "screen", contactIds: ["con_a", "con_b", "con_c", "con_d"], topicId: "top_newsletter", to: "subscribed", note: "they asked" });
      if ("error" in done) throw new Error(done.error);
      expect(done.left).toEqual({ theirOwn: 1, confirming: 1 });
      expect(done.note).toBe(
        "1 contact unsubscribed themselves and was left as they were: only they can come back, from an email's own links or a sign-up form and its confirmation. " +
          "1 contact is waiting to confirm a sign-up by email and was left as they were: their own click on the link subscribes them.",
      );
    }
    const states = await db.select().from(subscriptions).where(sql`topic_id = 'top_newsletter'`);
    const of = (id: string) => states.find((s) => s.contactId === id)?.state;
    expect([of("con_a"), of("con_b"), of("con_c"), of("con_d")]).toEqual(["unsubscribed", "pending", "subscribed", "subscribed"]);
    expect((await mailableFor(db, "top_newsletter", ["con_a"])).get("con_a")).toMatchObject({ mailable: false, why: "unsubscribed" });
    await db.transaction((tx) => recordConsent(tx, [{ contactId: "con_a", topicId: "top_newsletter", kind: "subscribed", basis: "consent", source: "contact" }]));
    expect((await mailableFor(db, "top_newsletter", ["con_a"])).get("con_a")).toMatchObject({ mailable: true });
  });
});
