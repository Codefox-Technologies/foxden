import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { newId } from "@/common/ids";

const SECRET = "fennec-feed-secret-0123456789abcdef-01";
process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";

describe("a leaver's work, passed to a colleague", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let admin: ReturnType<typeof import("@codefox/shared/testing/suite-door.ts").adminAsks>;
  let messages: typeof import("@codefox/shared/suite/admin-messages.ts");
  const [sam, ann, gone] = [newId("usr"), newId("usr"), newId("usr")];
  const ids = { open: newId("dl"), won: newId("dl"), lead: newId("ld"), qualified: newId("ld"), task: newId("tsk"), done: newId("tsk"), anns: newId("tsk") };

  const move = (to: string, secret = SECRET) => admin(messages.holdingsMove, { person: sam, to, by: null }, secret);
  const owners = async () => {
    const [d, l, t] = await Promise.all([
      db.select({ id: schema.deals.id, owner: schema.deals.ownerId }).from(schema.deals).where(inArray(schema.deals.id, [ids.open, ids.won])),
      db.select({ id: schema.leads.id, owner: schema.leads.ownerId }).from(schema.leads).where(inArray(schema.leads.id, [ids.lead, ids.qualified])),
      db.select({ id: schema.tasks.id, owner: schema.tasks.ownerId }).from(schema.tasks).where(inArray(schema.tasks.id, [ids.task, ids.done, ids.anns])),
    ]);
    return Object.fromEntries([...d, ...l, ...t].map((row) => [Object.entries(ids).find(([, id]) => id === row.id)![0], row.owner]));
  };

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    messages = await import("@codefox/shared/suite/admin-messages.ts");
    admin = (await import("@codefox/shared/testing/suite-door.ts")).adminAsks((await import("@/app/api/suite/call/route")).POST, "fennec", SECRET);
    await db.insert(schema.users).values([
      { id: sam, email: `${sam}@codefox.test`, name: "Sam", role: "member", disabledAt: new Date() },
      { id: ann, email: `${ann}@codefox.test`, name: "Ann", role: "member" },
      { id: gone, email: `${gone}@codefox.test`, name: "Gone", role: "member", disabledAt: new Date() },
    ]);
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Thandi", lastName: contactId, email: `${contactId}@example.test`, normalizedEmail: `${contactId}@example.test` });
    // Its own pipeline: a fresh database has none, and another test's may ask for more than an owner.
    const [brandId, pipelineId, open, won] = [newId("br"), newId("pl"), newId("stg"), newId("stg")];
    await db.insert(schema.brands).values({ id: brandId, name: "Hand-over", slug: brandId });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, name: "Hand-over", slug: pipelineId });
    await db.insert(schema.pipelineStages).values([
      { id: open, pipelineId, name: "Open", slug: "open", position: 0 },
      { id: won, pipelineId, name: "Won", slug: "won", position: 1, isWon: true },
    ]);
    await db.insert(schema.deals).values([
      { id: ids.open, pipelineId, stageId: open, contactId, ownerId: sam, title: "Open", status: "open" },
      { id: ids.won, pipelineId, stageId: won, contactId, ownerId: sam, title: "Won", status: "won", wonAt: new Date() },
    ]);
    await db.insert(schema.leads).values([
      { id: ids.lead, contactId, brandId, ownerId: sam },
      { id: ids.qualified, contactId, brandId, ownerId: sam, qualifiedDealId: ids.won },
    ]);
    await db.insert(schema.tasks).values([
      { id: ids.task, title: "Call back", ownerId: sam },
      { id: ids.done, title: "Done", ownerId: sam, completedAt: new Date() },
      { id: ids.anns, title: "Ann's", ownerId: ann },
    ]);
  });
  afterAll(async () => { await sql.end(); });

  it("answers only Admin's signature", async () => {
    expect((await move(ann, "another-secret-0123456789abcdef-01234")).status).toBe(401);
    expect(await owners()).toMatchObject({ open: sam, lead: sam, task: sam });
  });

  it("counts what they still hold, with no titles", async () => {
    const answer = await (await admin(messages.holdingsRead, { person: sam })).json();
    expect(answer).toEqual({ v: 1, app: "fennec", person: "off", holdings: [
      { kind: "deals", count: 1, private: 0, left: null }, { kind: "leads", count: 1, private: 0, left: null }, { kind: "tasks", count: 1, private: 0, left: null },
    ] });
  });

  it("moves nothing to somebody switched off or unknown", async () => {
    for (const to of [gone, "usr_nobody"]) {
      const res = await move(to);
      expect([res.status, await res.json()]).toEqual([409, { error: "unknown_receiver" }]);
    }
    expect(await owners()).toMatchObject({ open: sam, lead: sam, task: sam });
  });

  it("passes open work to a colleague, leaves what is closed, queues no mail, and finds nothing the second time", async () => {
    const before = new Set((await db.select({ id: schema.jobOutbox.id }).from(schema.jobOutbox)).map((job) => job.id));
    const first = await (await move(ann)).json();
    expect(first.moved).toEqual([
      { kind: "deals", moved: 1, private: 0, left: 0, reason: null }, { kind: "leads", moved: 1, private: 0, left: 0, reason: null }, { kind: "tasks", moved: 1, private: 0, left: 0, reason: null },
    ]);
    expect(await owners()).toEqual({ open: ann, won: sam, lead: ann, qualified: sam, task: ann, done: sam, anns: ann });
    // Nobody outside is written to: the only jobs a change of owner may queue are the colleague's own notices.
    const queued = (await db.select({ id: schema.jobOutbox.id, kind: schema.jobOutbox.kind }).from(schema.jobOutbox)).filter((job) => !before.has(job.id));
    expect(queued.map((job) => job.kind).filter((kind) => /mail|send|sequence|outreach/i.test(kind))).toEqual([]);

    const again = await (await move(ann)).json();
    expect(again.moved.map((m: { moved: number }) => m.moved)).toEqual([0, 0, 0]);
    const [audit] = await db.select({ actor: schema.auditEvents.actorUserId }).from(schema.auditEvents).where(eq(schema.auditEvents.entityId, ids.open));
    expect(audit).toEqual({ actor: null });
  });
});
