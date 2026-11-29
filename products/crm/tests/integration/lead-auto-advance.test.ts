import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { newId } from "@/common/ids";

/**
 * The ladder a background job may climb, against a real database.
 *
 * `autoAdvanceVerdict` already covers C-3's table cell by cell as pure logic
 * (src/modules/leads/auto-advance.test.ts). What can only be proved here is that
 * the four no-op cells really write NOTHING — no row, no activity, no audit
 * entry, no thrown error — and that `discovery_completed_at` is stamped exactly
 * once however the evidence arrives.
 */
describe("autoAdvanceLead", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let autoAdvanceLead: typeof import("@/modules/leads/auto-advance").autoAdvanceLead;
  let advanceLeadStatus: typeof import("@/modules/leads/service").advanceLeadStatus;
  let openWorkingLead: typeof import("@/modules/leads/service").openWorkingLead;
  let createInboundLead: typeof import("@/modules/leads/service").createInboundLead;
  let leadStageHistory: typeof import("@/modules/leads/stage-history").leadStageHistory;

  let brandId: string;
  let userId: string;

  const because = (title: string) => ({
    title,
    source: "calendar",
    payload: { eventId: "evt_fixture" },
  });

  async function seedLead(status: string): Promise<{ leadId: string; contactId: string }> {
    const tag = newId("t");
    const { leadId, contactId } = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Ladder",
        lastName: tag,
        email: `ladder-${tag}@example.test`,
        companyName: `Ladder ${tag}`,
        brandId,
        source: "manual",
        createSlaTask: false,
      }),
    );
    if (status !== "new") {
      await db
        .update(schema.leads)
        .set({ status: status as never })
        .where(eq(schema.leads.id, leadId));
    }
    return { leadId, contactId };
  }

  async function countsFor(leadId: string, contactId: string) {
    const audits = await db
      .select()
      .from(schema.auditEvents)
      .where(
        and(eq(schema.auditEvents.entityType, "lead"), eq(schema.auditEvents.entityId, leadId)),
      );
    const acts = await db
      .select()
      .from(schema.activities)
      .where(and(eq(schema.activities.contactId, contactId), eq(schema.activities.kind, "system")));
    const [row] = await db
      .select({ status: schema.leads.status, sat: schema.leads.discoveryCompletedAt })
      .from(schema.leads)
      .where(eq(schema.leads.id, leadId));
    return { audits: audits.length, acts: acts.length, ...row! };
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ autoAdvanceLead } = await import("@/modules/leads/auto-advance"));
    ({ advanceLeadStatus, createInboundLead, openWorkingLead } = await import(
      "@/modules/leads/service"
    ));
    ({ leadStageHistory } = await import("@/modules/leads/stage-history"));

    brandId = newId("br");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Ladder Brand" });
    userId = newId("usr");
    await db.insert(schema.users).values({
      id: userId,
      email: `ladder-${userId}@codefox.test`,
      name: "Ladder Rep",
      role: "member",
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("climbs forward from every rung below it", async () => {
    for (const [from, to] of [
      ["new", "discovery_booked"],
      ["new", "discovery_completed"],
      ["contacted", "discovery_booked"],
      ["contacted", "discovery_completed"],
      ["discovery_booked", "discovery_completed"],
    ] as const) {
      const { leadId } = await seedLead(from);
      const outcome = await db.transaction((tx) =>
        autoAdvanceLead(tx, { leadId, to, actorUserId: userId, because: because("moved") }),
      );
      expect(`${from}→${to}: ${outcome}`).toBe(`${from}→${to}: advanced`);
      const [row] = await db
        .select({ status: schema.leads.status })
        .from(schema.leads)
        .where(eq(schema.leads.id, leadId));
      expect(row!.status).toBe(to);
    }
  });

  it("writes nothing at all for the four cells that do nothing", async () => {
    for (const [from, to, expected] of [
      ["discovery_booked", "discovery_booked", "already_there"],
      ["discovery_completed", "discovery_completed", "already_there"],
      ["discovery_completed", "discovery_booked", "never_back"],
    ] as const) {
      const { leadId, contactId } = await seedLead(from);
      const before = await countsFor(leadId, contactId);
      const outcome = await db.transaction((tx) =>
        autoAdvanceLead(tx, { leadId, to, actorUserId: userId, because: because("moved") }),
      );
      expect(`${from}→${to}: ${outcome}`).toBe(`${from}→${to}: ${expected}`);
      expect(await countsFor(leadId, contactId)).toEqual(before);
    }
  });

  it("leaves a converted or disqualified lead alone, and does not throw", async () => {
    for (const terminal of ["converted", "disqualified"] as const) {
      for (const to of ["discovery_booked", "discovery_completed"] as const) {
        const { leadId, contactId } = await seedLead(terminal);
        const before = await countsFor(leadId, contactId);
        const outcome = await db.transaction((tx) =>
          autoAdvanceLead(tx, { leadId, to, actorUserId: userId, because: because("moved") }),
        );
        expect(`${terminal}→${to}: ${outcome}`).toBe(`${terminal}→${to}: terminal`);
        expect(await countsFor(leadId, contactId)).toEqual(before);
      }
    }
  });

  it("answers no_lead for an id that is not there, rather than throwing", async () => {
    await expect(
      db.transaction((tx) =>
        autoAdvanceLead(tx, {
          leadId: newId("lead"),
          to: "discovery_booked",
          actorUserId: null,
          because: because("moved"),
        }),
      ),
    ).resolves.toBe("no_lead");
  });

  it("stamps the discovery-sat moment exactly once, whatever order the evidence arrives in", async () => {
    const { leadId } = await seedLead("new");
    await db.transaction((tx) =>
      autoAdvanceLead(tx, {
        leadId,
        to: "discovery_completed",
        actorUserId: userId,
        because: because("held"),
      }),
    );
    const first = (
      await db
        .select({ sat: schema.leads.discoveryCompletedAt })
        .from(schema.leads)
        .where(eq(schema.leads.id, leadId))
    )[0]!.sat;
    expect(first).not.toBeNull();

    // A rep drags it back, then a second meeting is recorded: the stamp must not move.
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId, to: "discovery_booked", actorUserId: userId }),
    );
    await db.transaction((tx) =>
      autoAdvanceLead(tx, {
        leadId,
        to: "discovery_completed",
        actorUserId: userId,
        because: because("held again"),
      }),
    );
    const second = (
      await db
        .select({ sat: schema.leads.discoveryCompletedAt })
        .from(schema.leads)
        .where(eq(schema.leads.id, leadId))
    )[0]!.sat;
    expect(second?.toISOString()).toBe(first?.toISOString());
  });

  it("records an automatic move as a sentence, with a null actor when nobody can be named", async () => {
    const { leadId, contactId } = await seedLead("contacted");
    await db.transaction((tx) =>
      autoAdvanceLead(tx, {
        leadId,
        to: "discovery_booked",
        actorUserId: null,
        because: {
          title: "Moved to Discovery booked: meeting with Thabo Nkosi on Tue 22 Sep 14:00",
          source: "calendar",
          payload: { eventId: "evt_abc" },
        },
      }),
    );

    const [activity] = await db
      .select()
      .from(schema.activities)
      .where(and(eq(schema.activities.contactId, contactId), eq(schema.activities.kind, "system")))
      .orderBy(desc(schema.activities.createdAt));
    expect(activity!.title).toMatch(/^Moved to Discovery booked: meeting with Thabo Nkosi/);
    expect(activity!.actorUserId).toBeNull();
    expect(activity!.payload).toMatchObject({ leadId, source: "calendar", eventId: "evt_abc" });

    const history = await leadStageHistory(db, leadId);
    expect(history[0]).toMatchObject({
      from: "contacted",
      to: "discovery_booked",
      actorUserId: null,
      actorName: null,
      source: "calendar",
      detail: { eventId: "evt_abc" },
    });
  });

  it("leaves a human move looking like one — no source, a named actor", async () => {
    const { leadId } = await seedLead("new");
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId, to: "contacted", actorUserId: userId }),
    );
    const history = await leadStageHistory(db, leadId);
    expect(history[0]).toMatchObject({
      from: "new",
      to: "contacted",
      actorUserId: userId,
      actorName: "Ladder Rep",
      source: null,
      detail: {},
    });
  });

  it("lists every move this feature made, and whether a person put it back", async () => {
    const { automaticStageMoves } = await import("@/modules/leads/stage-history");
    const kept = await seedLead("new");
    const undone = await seedLead("new");
    for (const lead of [kept, undone]) {
      await db.transaction((tx) =>
        autoAdvanceLead(tx, {
          leadId: lead.leadId,
          to: "discovery_booked",
          actorUserId: null,
          because: because("moved"),
        }),
      );
    }
    // A rep puts one of them back — the one direct piece of evidence that the
    // email match chose the wrong lead.
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId: undone.leadId, to: "contacted", actorUserId: userId }),
    );

    const all = await automaticStageMoves(db, { days: 1, limit: 500 });
    const mine = new Map(all.map((m) => [m.leadId, m]));
    expect(mine.get(kept.leadId)).toMatchObject({
      to: "discovery_booked",
      source: "calendar",
      reversedAt: null,
      reversedBy: null,
    });
    expect(mine.get(undone.leadId)).toMatchObject({
      to: "discovery_booked",
      source: "calendar",
      reversedTo: "contacted",
      reversedBy: "Ladder Rep",
    });
    expect(mine.get(undone.leadId)!.reversedAt).not.toBeNull();

    const reversed = await automaticStageMoves(db, { days: 1, reversedOnly: true, limit: 500 });
    const ids = new Set(reversed.map((m) => m.leadId));
    expect(ids.has(undone.leadId)).toBe(true);
    expect(ids.has(kept.leadId)).toBe(false);
    // A rep's own move is never in this list, whatever else it shares.
    expect(reversed.every((m) => m.source !== "")).toBe(true);
  });

  it("picks the same lead a repeat enquiry would fold onto", async () => {
    // Two open leads for one person: the fold takes the most recently created.
    const tag = newId("t");
    const email = `two-leads-${tag}@example.test`;
    const first = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Two",
        lastName: tag,
        email,
        companyName: `Two ${tag}`,
        brandId,
        source: "manual",
        createSlaTask: false,
      }),
    );
    // skipFold is how a CSV re-import makes a second open lead for the same person.
    const second = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Two",
        lastName: tag,
        email,
        companyName: `Two ${tag}`,
        brandId,
        source: "manual",
        createSlaTask: false,
        skipFold: true,
        allowDuplicate: true,
      }),
    );
    expect(second.leadId).not.toBe(first.leadId);

    const chosen = await openWorkingLead(db, first.contactId);
    expect(chosen?.id).toBe(second.leadId);

    // And the fold itself agrees — same contact, same answer.
    const repeat = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Two",
        lastName: tag,
        email,
        companyName: `Two ${tag}`,
        brandId,
        source: "manual",
        createSlaTask: false,
      }),
    );
    expect(repeat.createdLead).toBe(false);
    expect(repeat.leadId).toBe(second.leadId);
  });
});
