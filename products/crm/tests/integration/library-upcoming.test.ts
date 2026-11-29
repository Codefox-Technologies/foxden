import { sql as q } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * The meetings coming up with a company's people (Library's brain, B4): `library.meetings.upcoming` answers from the
 * invites Fennec's calendar sync keeps on its contacts' timelines, one entry per invite and company, with only that
 * company's addresses on it. Against the real database; Library's side is tested in Library.
 */
describe("the upcoming-meetings lookup Library asks", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let lookups: typeof import("@/modules/library/lookups");
  let contract: typeof import("@codefox/shared/contracts/library-fennec.ts");

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    lookups = await import("@/modules/library/lookups");
    contract = await import("@codefox/shared/contracts/library-fennec.ts");
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  async function company(name: string) {
    const id = newId("cmp");
    await db.insert(schema.companies).values({ id, name });
    return id;
  }

  async function contact(companyId: string | null, first = "Ana") {
    const id = newId("cnt");
    const email = `${first.toLowerCase()}-${id.slice(-8).toLowerCase()}@client.example`;
    await db.insert(schema.contacts).values({ id, firstName: first, lastName: "Lopez", email, normalizedEmail: email, source: "outbound", companyId });
    return { id, email };
  }

  /** A synced invite on a contact's timeline, as the calendar sync records one. */
  async function invite(contactId: string, eventId: string, start: string, opts: { source?: string; subject?: string } = {}) {
    await db.insert(schema.activities).values({
      id: newId("act"),
      kind: "meeting",
      subjectType: "contact",
      subjectId: contactId,
      contactId,
      title: `Meeting \u2014 ${opts.subject ?? "Renewal review"}`,
      occurredAt: new Date(start),
      payload: { source: opts.source ?? "gcal-sync", eventId, start, end: new Date(Date.parse(start) + 30 * 60_000).toISOString() },
    });
  }

  const upcoming = (companyIds: string[], from: string, to: string) =>
    lookups.answerLookup(db, contract.buildLibraryLookup({ type: "library.meetings.upcoming", orgId: "org_upcoming_test", id: newId("lku"), companyIds, from, to }));

  it("answers each invite once per company, soonest first, with that company's people on it and its subject", async () => {
    const northwind = await company("Northwind");
    const acme = await company("Acme");
    const ana = await contact(northwind, "Ana");
    const bo = await contact(northwind, "Bo");
    const cy = await contact(acme, "Cy");
    const event = `evt-${newId("x")}`;
    await invite(ana.id, event, "2030-03-02T10:00:00.000Z");
    await invite(bo.id, event, "2030-03-02T10:00:00.000Z");
    await invite(cy.id, event, "2030-03-02T10:00:00.000Z");
    await invite(ana.id, `evt-${newId("x")}`, "2030-03-02T09:00:00.000Z", { subject: "Kick-off" });
    const answer = contract.fennecUpcomingAnswerSchema.parse(await upcoming([northwind, acme], "2030-03-02T08:00:00.000Z", "2030-03-02T12:00:00.000Z"));
    expect(answer.meetings.map((m) => [m.title, m.companyId, m.start])).toEqual([
      ["Kick-off", northwind, "2030-03-02T09:00:00.000Z"],
      ["Renewal review", northwind, "2030-03-02T10:00:00.000Z"],
      ["Renewal review", acme, "2030-03-02T10:00:00.000Z"],
    ]);
    const renewal = answer.meetings[1]!;
    expect(renewal.people.sort()).toEqual([ana.email, bo.email].sort());
    expect(renewal.end).toBe("2030-03-02T10:30:00.000Z");
    expect(answer.meetings[2]!.people).toEqual([cy.email]);
    // The same invite has the same id for both companies, and it is not the calendar's own.
    expect(answer.meetings[2]!.id).toBe(renewal.id);
    expect(JSON.stringify(answer)).not.toContain(event);
  });

  it("knows only the companies it was asked about, only inside the window, and only synced invites", async () => {
    const asked = await company("Globex");
    const other = await company("Initech");
    const a = await contact(asked);
    const b = await contact(other);
    await invite(a.id, `evt-${newId("x")}`, "2030-04-01T07:59:00.000Z");
    await invite(a.id, `evt-${newId("x")}`, "2030-04-01T12:00:00.000Z");
    await invite(b.id, `evt-${newId("x")}`, "2030-04-01T09:00:00.000Z");
    // A meeting a rep logged by hand, or Arctic's recording, is not an invite still to come.
    await invite(a.id, `evt-${newId("x")}`, "2030-04-01T09:00:00.000Z", { source: "arctic" });
    expect(await upcoming([asked], "2030-04-01T08:00:00.000Z", "2030-04-01T12:00:00.000Z")).toEqual({ meetings: [] });
  });

  it("keeps the id when the invite moves", async () => {
    const id = await company("Umbrella");
    const person = await contact(id);
    const event = `evt-${newId("x")}`;
    await invite(person.id, event, "2030-05-01T09:00:00.000Z");
    const before = (await upcoming([id], "2030-05-01T00:00:00.000Z", "2030-05-02T00:00:00.000Z")) as { meetings: Array<{ id: string }> };
    await db.update(schema.activities).set({ occurredAt: new Date("2030-05-01T15:00:00.000Z") }).where(q`${schema.activities.payload}->>'eventId' = ${event}`);
    const after = (await upcoming([id], "2030-05-01T00:00:00.000Z", "2030-05-02T00:00:00.000Z")) as { meetings: Array<{ id: string; start: string }> };
    expect(after.meetings).toEqual([expect.objectContaining({ id: before.meetings[0]!.id, start: "2030-05-01T15:00:00.000Z" })]);
  });
});
