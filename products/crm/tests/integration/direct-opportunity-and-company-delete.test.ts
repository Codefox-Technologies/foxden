import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Two gaps a fresh-install test found. An opportunity opened
 * straight from New opportunity left its person's lead at New, so one person
 * counted as a lead and a contact at once. And a company could not be deleted
 * at all, even an empty duplicate.
 */
describe("an opportunity opened directly, and deleting a company", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let leads: typeof import("@/modules/leads/service");
  let companies: typeof import("@/modules/companies/service");
  let createTask: typeof import("@/modules/tasks/service").createTask;

  const repId = newId("usr");
  const brandId = newId("br");
  const pipelineId = newId("pip");
  let stageId = "";

  async function newLead() {
    const tag = newId("t");
    return db.transaction((tx) =>
      leads.createInboundLead(tx, {
        firstName: "Nia",
        lastName: tag,
        email: `nia-${tag}@example.test`,
        companyName: `Direct ${tag}`,
        brandId,
        source: "manual",
        createSlaTask: false,
        ownerId: repId,
      }),
    );
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    leads = await import("@/modules/leads/service");
    companies = await import("@/modules/companies/service");
    ({ createTask } = await import("@/modules/tasks/service"));
    await db.insert(schema.users).values({ id: repId, email: `${repId}@example.test`, name: "Rep", role: "admin" });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Direct" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Sales" });
    stageId = newId("stg");
    await db.insert(schema.pipelineStages).values({ id: stageId, pipelineId, name: "Qualified", slug: `q-${pipelineId}`, position: 0 });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("converts the person's open lead onto an opportunity opened directly, from New", async () => {
    const { leadId, contactId } = await newLead();
    const dealId = await db.transaction((tx) =>
      leads.createDealForPerson(tx, { title: "Direct deal", pipelineId, contactId, currency: "USD", stageId }, { actorUserId: repId, source: "manual" }),
    );
    const [lead] = await db.select().from(schema.leads).where(eq(schema.leads.id, leadId));
    expect(lead!.status).toBe("converted");
    expect(lead!.qualifiedDealId).toBe(dealId);
    const [deal] = await db.select().from(schema.deals).where(eq(schema.deals.id, dealId));
    expect(deal!.contactId).toBe(contactId);
  });

  it("opens a plain opportunity for a person with no open lead", async () => {
    const { leadId, contactId } = await newLead();
    await db.update(schema.leads).set({ status: "disqualified" }).where(eq(schema.leads.id, leadId));
    const dealId = await db.transaction((tx) =>
      leads.createDealForPerson(tx, { title: "Plain deal", pipelineId, contactId, currency: "USD", stageId }, { actorUserId: repId, source: "manual" }),
    );
    const [lead] = await db.select().from(schema.leads).where(eq(schema.leads.id, leadId));
    expect(lead!.status).toBe("disqualified");
    expect(lead!.qualifiedDealId).toBeNull();
    expect((await db.select().from(schema.deals).where(eq(schema.deals.id, dealId))).length).toBe(1);
  });

  it("refuses to delete a company that still has people and leads, naming them", async () => {
    const { contactId } = await newLead();
    const [contact] = await db.select().from(schema.contacts).where(eq(schema.contacts.id, contactId));
    await expect(
      db.transaction((tx) => companies.deleteCompany(tx, { companyId: contact!.companyId!, actorUserId: repId })),
    ).rejects.toThrow(/still has 1 people and 1 leads\. Merge it into the right company instead/);
  });

  it("deletes an empty company with its own tasks, and audits it", async () => {
    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: `Typo ${companyId}`, normalizedName: `typo ${companyId}` });
    const taskId = await db.transaction((tx) => createTask(tx, { title: "Check the name", subjectType: "company", subjectId: companyId }));
    await db.transaction((tx) => companies.deleteCompany(tx, { companyId, actorUserId: repId }));
    expect((await db.select().from(schema.companies).where(eq(schema.companies.id, companyId))).length).toBe(0);
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId))).length).toBe(0);
    const audit = await db.select().from(schema.auditEvents).where(eq(schema.auditEvents.entityId, companyId));
    expect(audit.map((a) => a.action)).toEqual(["company.deleted"]);
  });
});
