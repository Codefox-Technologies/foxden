import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Auto-nurture (Bastian, 2026-12-23 standup). A lead touched too many times with
 * no reply parks in Nurture, comes back after the period, and returns to the
 * active list on its own. Everything is instance-configurable: the switch is
 * off by default, the threshold and period are numbers.
 */
describe("the auto-nurture sweep", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let s: typeof import("@/db/schema");
  let nurture: typeof import("@/modules/leads/nurture");
  let registry: typeof import("@/modules/settings/registry");
  const stamp = Date.now().toString(36);
  const ids = { owner: newId("usr"), brand: newId("brd") };

  /** A contact with a lead at `status`, created `createdDaysAgo` ago. Returns the lead id and its contact id. */
  const lead = async (status: string, createdDaysAgo = 1) => {
    const contactId = newId("cnt");
    const leadId = newId("ld");
    const createdAt = new Date(Date.now() - createdDaysAgo * 86_400_000);
    await db.insert(s.contacts).values({ id: contactId, firstName: "Lee", lastName: leadId.slice(-4) });
    await db.insert(s.leads).values({ id: leadId, contactId, brandId: ids.brand, source: "website", status, createdAt });
    return { leadId, contactId };
  };

  /** `n` outbound emails on a contact, each a touch the sweep counts. */
  const emails = (contactId: string, n: number, at = new Date()) =>
    db.insert(s.activities).values(
      Array.from({ length: n }, () => ({
        id: newId("act"),
        kind: "email_sent" as const,
        subjectType: "contact" as const,
        subjectId: contactId,
        contactId,
        title: "Email sent",
        occurredAt: at,
      })),
    );

  /** A LinkedIn message logged as sent: counts toward the threshold whatever outreach_channels says. */
  const linkedin = (contactId: string, at = new Date()) =>
    db.insert(s.activities).values({
      id: newId("act"),
      kind: "note",
      subjectType: "contact",
      subjectId: contactId,
      contactId,
      title: "LinkedIn",
      payload: { channel: "linkedin" },
      occurredAt: at,
    });

  const statusOf = async (leadId: string) =>
    (await db.select({ status: s.leads.status }).from(s.leads).where(eq(s.leads.id, leadId)).limit(1))[0]?.status;

  const comeBackTask = async (contactId: string) =>
    (await db
      .select({ dueAt: s.tasks.dueAt, completedAt: s.tasks.completedAt })
      .from(s.tasks)
      .where(and(eq(s.tasks.contactId, contactId), eq(s.tasks.slaKind, "nurture")))
      .limit(1))[0];

  const setAuto = (enabled: boolean, afterTouches = 3, periodMonths = 3) =>
    db.transaction(async (tx) => {
      await registry.setSetting(tx, "nurture_auto_enabled", enabled, ids.owner);
      await registry.setSetting(tx, "nurture_after_touches", afterTouches, ids.owner);
      await registry.setSetting(tx, "nurture_period_months", periodMonths, ids.owner);
    });

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    s = await import("@/db/schema");
    nurture = await import("@/modules/leads/nurture");
    registry = await import("@/modules/settings/registry");
    await db.insert(s.users).values({ id: ids.owner, email: `owner-${stamp}@larkmoor.test`, name: "Owner" });
    await db.insert(s.brands).values({ id: ids.brand, name: "Larkmoor", slug: `b-${stamp}` });
    // Nurture is an offered stage already (migration-seeded lead_stage), so a lead can be parked there.
  });
  afterAll(async () => {
    await sql.end();
  });

  it("parks an unanswered lead over the threshold (LinkedIn counted) when on, and leaves the others alone", async () => {
    await setAuto(true, 3, 3);
    const over = await lead("new"); // 2 emails + 1 LinkedIn = 3, at the threshold
    await emails(over.contactId, 2);
    await linkedin(over.contactId);
    const below = await lead("new"); // 2 touches, under
    await emails(below.contactId, 2);
    const reached = await lead("contacted"); // past the pre-reached stages
    await emails(reached.contactId, 5);

    const now = new Date();
    const result = await nurture.sweepNurtureAuto(db, now);

    expect(await statusOf(over.leadId)).toBe("nurture");
    expect(await statusOf(below.leadId)).toBe("new");
    expect(await statusOf(reached.leadId)).toBe("contacted");
    expect(result.parked).toBeGreaterThanOrEqual(1);

    // The come-back task is dated now + the period (3 months), within a day.
    const task = await comeBackTask(over.contactId);
    const expected = new Date(now);
    expected.setMonth(expected.getMonth() + 3);
    expect(task?.completedAt).toBeNull();
    expect(Math.abs((task!.dueAt!.getTime() - expected.getTime()))).toBeLessThan(86_400_000);
  });

  it("parks nothing while the switch is off", async () => {
    await setAuto(false, 3, 3);
    const l = await lead("new");
    await emails(l.contactId, 4);
    await nurture.sweepNurtureAuto(db, new Date());
    expect(await statusOf(l.leadId)).toBe("new");
  });

  it("returns a parked lead whose come-back is due, closing its task, and leaves a future one parked", async () => {
    await setAuto(false); // the return half runs whatever the switch says
    const due = await lead("new");
    const past = new Date(Date.now() - 86_400_000);
    await db.transaction((tx) =>
      nurture.nurtureLead(tx, { leadId: due.leadId, reason: "manual", comeBackAt: past, actorUserId: ids.owner }),
    );
    expect(await statusOf(due.leadId)).toBe("nurture");

    const future = await lead("new");
    const later = new Date(Date.now() + 90 * 86_400_000);
    await db.transaction((tx) =>
      nurture.nurtureLead(tx, { leadId: future.leadId, reason: "manual", comeBackAt: later, actorUserId: ids.owner }),
    );

    await nurture.sweepNurtureAuto(db, new Date());

    expect(await statusOf(due.leadId)).toBe("new");
    expect((await comeBackTask(due.contactId))?.completedAt).not.toBeNull();
    expect(await statusOf(future.leadId)).toBe("nurture");
  });

  it("does not count touches from before a prior return toward re-parking", async () => {
    const { leadId, contactId } = await lead("new", 30);
    // Old touches, before the lead came back from Nurture.
    const old = new Date(Date.now() - 20 * 86_400_000);
    await emails(contactId, 5, old);
    // The return event: the window the count starts from.
    const returnedAt = new Date(Date.now() - 10 * 86_400_000);
    await db.insert(s.auditEvents).values({
      id: newId("aud"),
      action: "lead.stage_changed",
      entityType: "lead",
      entityId: leadId,
      before: { status: "nurture" },
      after: { status: "new", source: "nurture_elapsed" },
      createdAt: returnedAt,
    });
    // Two fresh touches since: under the threshold of 3.
    await emails(contactId, 2);

    expect(await nurture.countLeadOutboundTouches(db, leadId)).toBe(2);

    await setAuto(true, 3, 3);
    await nurture.sweepNurtureAuto(db, new Date());
    expect(await statusOf(leadId)).toBe("new");
  });
});
