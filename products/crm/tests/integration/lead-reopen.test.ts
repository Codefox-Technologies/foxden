import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { newId } from "@/common/ids";

/**
 * A lead disqualified for contact data comes back when a way to the person is
 * found (Bramble Wealth sat dead on a wrong number while the SDR
 * agent knew the COO). On a real migrated database: the move, the history that
 * keeps the disqualification, and the refusals that keep a final loss final.
 */
describe("reopenLead", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let svc: typeof import("@/modules/leads/service");
  let history: typeof import("@/modules/leads/stage-history");
  let brandId: string;
  let userId: string;

  async function lostLead(reasonCode: string | null, reason: string, doNotCall = false) {
    const tag = newId("t");
    const { leadId, contactId } = await db.transaction((tx) =>
      svc.createInboundLead(tx, {
        firstName: "Reopen",
        lastName: tag,
        email: `reopen-${tag}@example.test`,
        companyName: `Reopen ${tag}`,
        brandId,
        source: "manual",
        createSlaTask: false,
      }),
    );
    await db.update(schema.leads).set({ ownerId: userId }).where(eq(schema.leads.id, leadId));
    await db.transaction((tx) => svc.disqualifyLead(tx, { leadId, reason, reasonCode: reasonCode as never, actorUserId: userId }));
    if (doNotCall) await db.update(schema.contacts).set({ doNotCall: true }).where(eq(schema.contacts.id, contactId));
    return { leadId, contactId };
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    svc = await import("@/modules/leads/service");
    history = await import("@/modules/leads/stage-history");
    brandId = newId("br");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Reopen Brand" });
    userId = newId("usr");
    await db.insert(schema.users).values({ id: userId, email: `reopen-${userId}@codefox.test`, name: "Reopen Rep", role: "member" });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  // Which reasons reopen is the reason's role since Day 6 (PROC-11): Other carries it here, as on an instance that ticked it.
  const otherReopens = (role: "reopens" | null) =>
    db.update(schema.optionListItems).set({ role }).where(and(eq(schema.optionListItems.list, "disqualify_reason"), eq(schema.optionListItems.key, "other")));

  it("reopens a wrong-number loss, clears the columns and keeps the disqualification in the history", async () => {
    const { leadId, contactId } = await lostLead("other", "Wrong number: the mobile reached someone else.");
    await otherReopens("reopens");
    const out = await db
      .transaction((tx) => svc.reopenLead(tx, { leadId, reason: "COO's mobile found through Lusha", to: "outreach_attempted", actorUserId: userId }))
      .finally(() => otherReopens(null));
    expect(out).toEqual({ status: "outreach_attempted", ownerId: userId });
    const [row] = await db.select().from(schema.leads).where(eq(schema.leads.id, leadId));
    expect(row).toMatchObject({ status: "outreach_attempted", disqualifiedAt: null, disqualifiedReason: null, disqualifiedReasonCode: null });
    const moves = await history.leadStageHistory(db, leadId);
    expect(moves.map((m) => [m.from, m.to])).toEqual([
      ["disqualified", "outreach_attempted"],
      ["new", "disqualified"],
    ]);
    expect(moves[0]!.detail).toMatchObject({ reopened: true, reason: "COO's mobile found through Lusha" });
    const [audit] = await db
      .select({ before: schema.auditEvents.before })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.id, moves[0]!.id));
    expect(audit!.before).toMatchObject({ status: "disqualified", reasonCode: "other", reason: "Wrong number: the mobile reached someone else." });
    const timeline = await db.select({ title: schema.activities.title, body: schema.activities.body }).from(schema.activities).where(eq(schema.activities.contactId, contactId));
    expect(timeline.find((a) => a.title?.includes("reopened"))?.body).toMatch(/was disqualified on .* as Other: Wrong number/); // the reason by its label, not its key
  });

  it("refuses a final loss, a do-not-call contact and a lead that is not disqualified", async () => {
    const fit = await lostLead("not_a_fit", "Too small for us.");
    await expect(db.transaction((tx) => svc.reopenLead(tx, { leadId: fit.leadId, reason: "new number", actorUserId: userId }))).rejects.toThrow(
      /does not reopen a lead/,
    );
    const dnc = await lostLead("other", "Switchboard only.", true);
    await expect(db.transaction((tx) => svc.reopenLead(tx, { leadId: dnc.leadId, reason: "new number", actorUserId: userId }))).rejects.toThrow(
      /do-not-call/,
    );
    const back = await lostLead("no_response", "Five calls, no answer.");
    await db.transaction((tx) => svc.reopenLead(tx, { leadId: back.leadId, reason: "Direct line found", actorUserId: userId }));
    await expect(db.transaction((tx) => svc.reopenLead(tx, { leadId: back.leadId, reason: "again", actorUserId: userId }))).rejects.toThrow(
      /Only a disqualified/,
    );
    const [row] = await db.select({ status: schema.leads.status }).from(schema.leads).where(eq(schema.leads.id, fit.leadId));
    expect(row!.status).toBe("disqualified");
  });
});
