import { and, eq, inArray, notInArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Lead writers racing each other. The other lead mutators lock the lead row before they read it; these did not:
 * two inbound enquiries for one contact with no open lead each saw none and each made one, and an owner set by a
 * person between a routing rule's "nobody owns it" check and its write was overwritten, with the audit row saying the
 * rule assigned it. Each test holds one writer's transaction open while the other starts, so the order is fixed.
 */
describe("leads under concurrent writers", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let svc: typeof import("@/modules/leads/service");
  let rules: typeof import("@/modules/automations/service");
  let userA: string;
  let userB: string;
  let brandId: string;
  let disabledRules: string[] = [];

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    svc = await import("@/modules/leads/service");
    rules = await import("@/modules/automations/service");
    userA = newId("usr");
    userB = newId("usr");
    brandId = newId("br");
    for (const [id, name] of [[userA, "Rep A"], [userB, "Rep B"]] as const) {
      await db.insert(schema.users).values({ id, email: `${id}@test.local`, name, role: "admin" });
    }
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Race Brand" });
    // Rules from other test files would run on this test's trigger too: set them aside, and put them back after.
    const others = await db
      .select({ id: schema.automationRules.id })
      .from(schema.automationRules)
      .where(and(eq(schema.automationRules.trigger, "lead_created"), eq(schema.automationRules.enabled, true)));
    disabledRules = others.map((r) => r.id);
    if (disabledRules.length > 0)
      await db.update(schema.automationRules).set({ enabled: false }).where(inArray(schema.automationRules.id, disabledRules));
  });

  afterAll(async () => {
    if (disabledRules.length > 0)
      await db.update(schema.automationRules).set({ enabled: true }).where(inArray(schema.automationRules.id, disabledRules));
    await sql.end({ timeout: 5 });
  });

  const enquiry = (extra: Record<string, unknown> = {}) => ({
    firstName: "Race",
    lastName: "Lead",
    brandId,
    source: "website" as const,
    ...extra,
  });

  /** A lead that is already done with (disqualified), so its contact has none open. */
  async function contactWithNoOpenLead() {
    const first = await db.transaction((tx) => svc.createInboundLead(tx, enquiry({ email: `${newId("x")}@example.com` })));
    await db.transaction((tx) => svc.assignLead(tx, { leadId: first.leadId, ownerId: userA, actorUserId: userA }));
    await db.transaction((tx) => svc.disqualifyLead(tx, { leadId: first.leadId, reasonCode: "spam", actorUserId: userA }));
    return first;
  }

  async function ownerOf(leadId: string) {
    return (await db.select({ ownerId: schema.leads.ownerId }).from(schema.leads).where(eq(schema.leads.id, leadId)))[0]!.ownerId;
  }

  it("two enquiries at once from a contact with no open lead make one lead, and the second folds onto it", async () => {
    for (let i = 0; i < 6; i++) {
      const done = await contactWithNoOpenLead();
      const existingContact = { contactId: done.contactId, companyId: null };

      const results = await Promise.all([
        db.transaction((tx) => svc.createInboundLead(tx, enquiry({ existingContact, message: "first" }))),
        db.transaction((tx) => svc.createInboundLead(tx, enquiry({ existingContact, message: "second" }))),
      ]);

      const open = await db
        .select({ id: schema.leads.id })
        .from(schema.leads)
        .where(and(eq(schema.leads.contactId, done.contactId), notInArray(schema.leads.status, ["converted", "disqualified"])));
      expect(open, "two open leads for one contact").toHaveLength(1);
      expect(results.filter((r) => r.createdLead)).toHaveLength(1);
      expect(new Set(results.map((r) => r.leadId)).size).toBe(1);
    }
  });

  it("a routing rule does not overwrite an owner a person set while it was running", async () => {
    const made = await db.transaction((tx) => svc.createInboundLead(tx, enquiry({ email: `${newId("x")}@example.com` })));
    const ruleId = await db.transaction((tx) =>
      rules.createRule(tx, {
        name: "Route new leads",
        trigger: "lead_created",
        conditions: {},
        actions: [{ type: "assign_owner", userId: userB }],
      } as never),
    );

    // A person assigns the lead to A and has not committed yet when the rule starts.
    let personHasIt!: () => void;
    const started = new Promise<void>((r) => (personHasIt = r));
    let commit!: () => void;
    const hold = new Promise<void>((r) => (commit = r));
    const person = db.transaction(async (tx) => {
      await svc.assignLead(tx, { leadId: made.leadId, ownerId: userA, actorUserId: userA });
      personHasIt();
      await hold;
    });
    await started;
    const rule = db.transaction((tx) =>
      rules.evaluateRules(tx, { trigger: "lead_created", leadId: made.leadId, contactId: made.contactId, brandId }),
    );
    await new Promise((r) => setTimeout(r, 300)); // the rule is now waiting on the person, or has already looked
    commit();
    await Promise.all([person, rule]);

    expect(await ownerOf(made.leadId), "the rule took the lead from the person who assigned it").toBe(userA);
    await db.delete(schema.automationRules).where(eq(schema.automationRules.id, ruleId));
  });

  it("two assignments of a lead to the same person are one change, one audit row", async () => {
    const made = await db.transaction((tx) => svc.createInboundLead(tx, enquiry({ email: `${newId("x")}@example.com` })));

    let firstHasIt!: () => void;
    const started = new Promise<void>((r) => (firstHasIt = r));
    let commit!: () => void;
    const hold = new Promise<void>((r) => (commit = r));
    const first = db.transaction(async (tx) => {
      await svc.assignLead(tx, { leadId: made.leadId, ownerId: userA, actorUserId: userA });
      firstHasIt();
      await hold;
    });
    await started;
    const second = db.transaction((tx) => svc.assignLead(tx, { leadId: made.leadId, ownerId: userA, actorUserId: userA }));
    await new Promise((r) => setTimeout(r, 300));
    commit();
    await Promise.all([first, second]);

    const audits = await db
      .select({ id: schema.auditEvents.id })
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.action, "lead.assigned"), eq(schema.auditEvents.entityId, made.leadId)));
    expect(audits).toHaveLength(1);
    expect(await ownerOf(made.leadId)).toBe(userA);
  });
});
