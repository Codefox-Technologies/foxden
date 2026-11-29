import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

// R2: a deal must inherit the activity that led to it. Before the fix, a lead's
// prior activity kept dealId null after conversion, so deal-scoped reads saw
// "zero meetings" on deals that had a full discovery call. Covers the forward
// fix (qualifyLead back-links) for single + multi-deal, and the 0057 backfill
// SQL for legacy rows. Fresh migrated PG17.
describe("deal history survives conversion (R2)", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let leadSvc: typeof import("@/modules/leads/service");
  let acts: typeof import("@/modules/activities/service");
  let userId: string;
  let brandId: string;
  let pipelineId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    leadSvc = await import("@/modules/leads/service");
    acts = await import("@/modules/activities/service");

    userId = newId("usr");
    brandId = newId("br");
    pipelineId = newId("pip");
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: "Convert Owner",
      role: "admin",
    });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Conv Brand" });
    await db.insert(schema.pipelines).values({
      id: pipelineId,
      brandId,
      slug: pipelineId,
      name: "Conv Pipeline",
    });
    await db.insert(schema.pipelineStages).values([
      { id: newId("stg"), pipelineId, name: "New", slug: `new-${pipelineId}`, position: 0 },
      { id: newId("stg"), pipelineId, name: "Won", slug: `won-${pipelineId}`, position: 1, isWon: true },
    ]);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  async function leadAtDiscovery(email: string) {
    const cap = await db.transaction((tx) =>
      leadSvc.createInboundLead(tx, {
        firstName: "Conv",
        lastName: newId("x").slice(-5),
        email,
        brandId,
        source: "website",
      }),
    );
    await db.transaction((tx) =>
      leadSvc.advanceLeadStatus(tx, { leadId: cap.leadId, to: "contacted", actorUserId: userId }),
    );
    await db.transaction((tx) =>
      leadSvc.advanceLeadStatus(tx, {
        leadId: cap.leadId,
        to: "discovery_completed",
        actorUserId: userId,
      }),
    );
    return { leadId: cap.leadId, contactId: cap.contactId };
  }

  const logMeeting = (contactId: string, title: string) =>
    db.transaction((tx) =>
      acts.recordActivity(tx, {
        kind: "meeting",
        subjectType: "contact",
        subjectId: contactId,
        contactId,
        dealId: null,
        actorUserId: userId,
        title,
      }),
    );

  const qualify = (leadId: string, contactId: string, newOpportunity?: boolean) =>
    db.transaction((tx) =>
      leadSvc.qualifyLead(tx, {
        leadId,
        deal: { title: `Deal ${leadId}`, pipelineId, contactId, currency: "USD", ownerId: userId },
        newOpportunity,
        actorUserId: userId,
      }),
    );

  const dealIdOfMeeting = async (title: string) =>
    (
      await db
        .select({ dealId: schema.activities.dealId })
        .from(schema.activities)
        .where(eq(schema.activities.title, title))
        .limit(1)
    )[0]?.dealId ?? null;

  const dealIdOfActivity = async (id: string) =>
    (
      await db
        .select({ dealId: schema.activities.dealId })
        .from(schema.activities)
        .where(eq(schema.activities.id, id))
        .limit(1)
    )[0]?.dealId ?? null;

  const leadCreatedAt = async (leadId: string) =>
    (
      await db
        .select({ c: schema.leads.createdAt })
        .from(schema.leads)
        .where(eq(schema.leads.id, leadId))
        .limit(1)
    )[0]!.c;

  it("back-links the pre-conversion meeting onto the new deal", async () => {
    const email = `single-${newId("x")}@ex.com`;
    const { leadId, contactId } = await leadAtDiscovery(email);
    const title = `Discovery ${newId("x")}`;
    await logMeeting(contactId, title);

    // Before conversion the meeting has no deal.
    expect(await dealIdOfMeeting(title)).toBeNull();

    const dealId = await qualify(leadId, contactId);

    // After conversion it belongs to the deal, and timeline(dealId) sees it.
    expect(await dealIdOfMeeting(title)).toBe(dealId);
    const timeline = await acts.timelineFor(db, { dealId });
    expect(timeline.some((a) => a.title === title)).toBe(true);
  });

  it("attaches each era's activity to the right deal across two conversions", async () => {
    const email = `multi-${newId("x")}@ex.com`;
    const { leadId: lead1, contactId } = await leadAtDiscovery(email);
    const m1 = `Discovery-1 ${newId("x")}`;
    await logMeeting(contactId, m1);
    const deal1 = await qualify(lead1, contactId);

    // Same person comes back: a second lead (merges to the same contact), a new
    // meeting, a second conversion. Their first opportunity is still open, so
    // the second is asked for in so many words (newOpportunity).
    const { leadId: lead2 } = await leadAtDiscovery(email);
    const m2 = `Discovery-2 ${newId("x")}`;
    await logMeeting(contactId, m2);
    const deal2 = await qualify(lead2, contactId, true);

    expect(deal1).not.toBe(deal2);
    expect(await dealIdOfMeeting(m1)).toBe(deal1); // first era stays on deal1
    expect(await dealIdOfMeeting(m2)).toBe(deal2); // second era on deal2
  });

  it("does NOT sweep pre-lead history or sibling partnership rows onto the deal", async () => {
    const email = `exclude-${newId("x")}@ex.com`;
    const { leadId, contactId } = await leadAtDiscovery(email);
    const created = await leadCreatedAt(leadId);

    // Pre-lead activity (a prior relationship) + a partnership-workflow system
    // row on the same deduped contact. Neither belongs on this sales deal.
    const preLead = newId("act");
    const partnerRow = newId("act");
    await db.insert(schema.activities).values([
      {
        id: preLead,
        kind: "meeting",
        subjectType: "contact",
        subjectId: contactId,
        contactId,
        dealId: null,
        title: `pre-lead ${preLead}`,
        occurredAt: new Date(created.getTime() - 60 * 60_000), // before this lead existed
      },
      {
        id: partnerRow,
        kind: "system",
        subjectType: "contact",
        subjectId: contactId,
        contactId,
        dealId: null,
        title: `partnership ${partnerRow}`,
        occurredAt: new Date(created.getTime() + 1000), // in-era, but a partnership row
        payload: { partnerLeadId: "plead_x" },
      },
    ]);

    await qualify(leadId, contactId);

    expect(await dealIdOfActivity(preLead)).toBeNull(); // pre-lead history stays off the deal
    expect(await dealIdOfActivity(partnerRow)).toBeNull(); // partnership row stays off the deal
  });

  it("0057 backfill links a legacy deal-less activity through the lead, skipping partnership rows", async () => {
    // A real conversion gives us a lead with qualified_deal_id + created_at.
    const email = `backfill-${newId("x")}@ex.com`;
    const { leadId, contactId } = await leadAtDiscovery(email);
    const dealId = await qualify(leadId, contactId);
    const created = await leadCreatedAt(leadId);

    // Reconstruct the pre-fix state: a deal-less meeting in this lead's era that
    // never got a deal_id, plus a partnership row the backfill must leave alone.
    const orphan = newId("act");
    const partnerRow = newId("act");
    await db.insert(schema.activities).values([
      {
        id: orphan,
        kind: "meeting",
        subjectType: "contact",
        subjectId: contactId,
        contactId,
        dealId: null,
        title: `legacy ${orphan}`,
        occurredAt: new Date(created.getTime() + 1000),
      },
      {
        id: partnerRow,
        kind: "system",
        subjectType: "contact",
        subjectId: contactId,
        contactId,
        dealId: null,
        title: `partnership ${partnerRow}`,
        occurredAt: new Date(created.getTime() + 1000),
        payload: { partnerLeadId: "plead_y" },
      },
    ]);

    const backfill = readFileSync("src/db/migrations/0057_deal_history_backfill.sql", "utf8");
    await sql.unsafe(backfill);

    expect(await dealIdOfActivity(orphan)).toBe(dealId); // linked through the lead
    expect(await dealIdOfActivity(partnerRow)).toBeNull(); // partnership row skipped
  });
});
