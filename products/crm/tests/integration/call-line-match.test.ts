import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { newId } from "@/common/ids";

/**
 * Bastian: a call to a person's HQ or direct line was filed against
 * nobody, so the Overview counted it Unattributed. `matchCallNumber` is the
 * one rule every call path asks: a mobile, else a direct line, a contact's own
 * HQ line, then their company's number; on a shared line the calling rep's
 * lead, else an open lead, else anybody, most recent activity first. Made-up
 * numbers only.
 */
describe("a call is filed on the person who owns the number", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let matchCallNumber: typeof import("@/modules/calls/attribution").matchCallNumber;
  let relinkUnmatchedCalls: typeof import("@/modules/calls/relink").relinkUnmatchedCalls;
  let processCloudtalkCall: typeof import("@/modules/capture/service").processCloudtalkCall;

  const tail = () => String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  const uk = () => `+4420${tail()}`;
  const day = (d: number) => new Date(Date.UTC(2026, 9, d, 9));

  let brandId: string;
  const rep = { a: newId("usr"), b: newId("usr"), c: newId("usr") };
  // Company one: a switchboard several people carry as their HQ line.
  const hq = uk();
  const direct = uk();
  const mobile = uk();
  // Company two: only the company record carries the number.
  const front = uk();
  const p: Record<string, string> = {};

  async function person(
    key: string,
    companyId: string,
    numbers: { phone?: string; directPhone?: string; hqPhone?: string },
    lead?: { owner: string; status?: string },
    activeOn?: number,
  ) {
    const id = newId("cnt");
    p[key] = id;
    await db.insert(schema.contacts).values({
      id,
      companyId,
      firstName: key,
      lastName: "Test",
      phone: numbers.phone ?? null,
      normalizedPhone: numbers.phone ?? null,
      directPhone: numbers.directPhone ?? null,
      hqPhone: numbers.hqPhone ?? null,
    });
    if (lead)
      await db.insert(schema.leads).values({
        id: newId("lead"),
        contactId: id,
        companyId,
        brandId,
        ownerId: lead.owner,
        status: (lead.status ?? "new") as never,
        createdAt: day(1),
      });
    if (activeOn)
      await db.insert(schema.activities).values({
        id: newId("act"),
        kind: "note",
        subjectType: "contact",
        subjectId: id,
        contactId: id,
        title: "Spoke to reception",
        occurredAt: day(activeOn),
      });
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ matchCallNumber } = await import("@/modules/calls/attribution"));
    ({ relinkUnmatchedCalls } = await import("@/modules/calls/relink"));
    ({ processCloudtalkCall } = await import("@/modules/capture/service"));

    brandId = newId("br");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Line Match Brand" });
    for (const [k, id] of Object.entries(rep))
      await db.insert(schema.users).values({ id, email: `rep-${k}-${id}@codefox.test`, name: `Rep ${k}`, role: "member" });
    const one = newId("cmp"), two = newId("cmp");
    await db.insert(schema.companies).values([
      { id: one, name: `Switchboard ${one}`, normalizedName: `switchboard ${one}`, phone: hq },
      { id: two, name: `Front Desk ${two}`, normalizedName: `front desk ${two}`, phone: front },
    ]);
    // Company one. Rep A owns Ada's lead; Bo's is open and the most recently
    // active; Cy is turned down; Di carries the HQ line AND her own direct line;
    // Ed only shares the company's number, with rep A's lead, active last.
    await person("Ada", one, { hqPhone: hq }, { owner: rep.a }, 3);
    await person("Bo", one, { hqPhone: hq }, { owner: rep.b }, 6);
    await person("Cy", one, { phone: mobile, hqPhone: hq }, { owner: rep.b, status: "disqualified" }, 9);
    await person("Di", one, { directPhone: direct, hqPhone: hq });
    await person("Ed", one, {}, { owner: rep.a }, 10);
    // Company two: nobody has a lead; Fi was active more recently than Gus.
    await person("Gus", two, {}, undefined, 2);
    await person("Fi", two, {}, undefined, 4);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  const match = (number: string, ownerId: string | null, at = day(12)) => matchCallNumber(db, { number, ownerId, at });

  it("a mobile names its one person, whoever rings", async () => {
    expect(await match(mobile, rep.a)).toEqual({ contactId: p.Cy, via: "mobile" });
  });

  it("a direct line wins over the HQ line its owner shares", async () => {
    expect(await match(direct, rep.a)).toEqual({ contactId: p.Di, via: "direct" });
  });

  it("on a shared HQ line, the calling rep's lead wins over a more recently active one", async () => {
    expect(await match(hq, rep.a)).toEqual({ contactId: p.Ada, via: "hq" });
  });

  it("a person whose own record carries the HQ line wins over one who only shares the company", async () => {
    // Ed is rep A's and the most recent, but nothing on Ed's record names the switchboard.
    expect((await match(hq, rep.a))?.contactId).not.toBe(p.Ed);
  });

  it("with no lead of the rep's on it, the most recently active open lead", async () => {
    // Cy is more recent than Bo, but disqualified.
    expect(await match(hq, rep.c)).toEqual({ contactId: p.Bo, via: "hq" });
    expect(await match(hq, null)).toEqual({ contactId: p.Bo, via: "hq" });
  });

  it("reads activity up to the call, not after it", async () => {
    // On the 5th Bo's last activity (the 6th) had not happened, and Ada's (the 3rd) had.
    expect(await match(hq, rep.c, day(5))).toEqual({ contactId: p.Ada, via: "hq" });
  });

  it("a company's number, with no leads, goes to its most recently active person", async () => {
    expect(await match(front, null)).toEqual({ contactId: p.Fi, via: "company" });
  });

  it("never crosses countries that share the trailing digits", async () => {
    expect(await match(`+1415${hq.slice(-7)}`, rep.a)).toBeNull();
    expect(await match(`+33${hq.slice(-9)}`, rep.a)).toBeNull();
  });

  it("files a live CloudTalk call to the HQ line on the rep's lead, says so, and moves the lead", async () => {
    const [ada] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, rep.a));
    const callId = newId("ct");
    const res = await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId,
        direction: "outbound",
        externalNumber: hq.replace(/^\+44/, "+44 ").replace(/(\d{2})(\d{4})(\d{4})$/, "$1 $2 $3"),
        agentEmail: ada!.email,
        startedAt: day(13).toISOString(),
        talkTimeSec: 0,
      } as never),
    );
    expect(res.contactId).toBe(p.Ada);
    const [row] = await db.select().from(schema.calls).where(eq(schema.calls.providerCallId, callId));
    const [entry] = await db.select().from(schema.activities).where(eq(schema.activities.id, row!.activityId!));
    expect(entry?.payload).toMatchObject({ via: "hq" });
    const [lead] = await db.select({ status: schema.leads.status }).from(schema.leads).where(eq(schema.leads.contactId, p.Ada!));
    expect(lead?.status).toBe("outreach_attempted");
  });

  it("re-links the calls stored with nobody: a dry run first, then once, and never twice", async () => {
    const stored = { hq: newId("call"), front: newId("call"), stranger: newId("call") };
    const numbers = { hq, front, stranger: uk() };
    for (const key of ["hq", "front", "stranger"] as const)
      await db.insert(schema.calls).values({
        id: stored[key],
        provider: "cloudtalk",
        providerCallId: newId("ct"),
        direction: "outbound",
        externalNumber: numbers[key],
        ownerId: rep.b,
        startedAt: day(11),
      });
    const mine = (r: { linked: Array<{ callId: string; contactId: string; via: string }> }) =>
      r.linked.filter((c) => Object.values(stored).includes(c.callId)).map((c) => [c.callId, c.contactId, c.via]).sort();

    const dry = await relinkUnmatchedCalls(db);
    expect(dry.dryRun).toBe(true);
    expect(mine(dry)).toEqual(
      [
        [stored.hq, p.Bo, "hq"], // rep B's own lead on the switchboard, not the one rep B turned down
        [stored.front, p.Fi, "company"],
      ].sort(),
    );
    const untouched = await db.select().from(schema.calls).where(inArray(schema.calls.id, Object.values(stored)));
    expect(untouched.every((c) => c.contactId === null && c.activityId === null)).toBe(true);

    expect(mine(await relinkUnmatchedCalls(db, { run: true }))).toEqual(mine(dry));
    const linked = await db.select().from(schema.calls).where(inArray(schema.calls.id, Object.values(stored)));
    const byId = new Map(linked.map((c) => [c.id, c]));
    expect(byId.get(stored.hq)?.contactId).toBe(p.Bo);
    expect(byId.get(stored.front)?.contactId).toBe(p.Fi);
    expect(byId.get(stored.stranger)?.contactId).toBeNull();
    const [entry] = await db.select().from(schema.activities).where(eq(schema.activities.id, byId.get(stored.hq)!.activityId!));
    expect(entry).toMatchObject({ kind: "call", contactId: p.Bo, payload: expect.objectContaining({ via: "hq", relinked: true }) });

    // Safe to run again: nothing of these is linked twice, the stranger stays nobody's.
    expect(mine(await relinkUnmatchedCalls(db, { run: true }))).toEqual([]);
    const entries = await db.select().from(schema.activities).where(eq(schema.activities.contactId, p.Bo!));
    expect(entries.filter((a) => a.kind === "call")).toHaveLength(1);
  });
});
