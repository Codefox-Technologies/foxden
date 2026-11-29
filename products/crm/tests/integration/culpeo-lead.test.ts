import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Culpeo → Fennec (FNC-550) through the real routes and database: who a visitor is, by email, and "Add as a lead",
 * which opens an inbound lead the website form's way, attaches to a person already here, and answers the same lead
 * on a second press for the same conversation.
 */
const SECRET = "culpeo-fennec-integration-secret-000000000";
process.env.CULPEO_FENNEC_SECRET = SECRET;
process.env.APP_ORIGIN = "https://crm.test.invalid";

type Json = Record<string, unknown>;

describe("Culpeo asks Fennec", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let and: typeof import("drizzle-orm").and;
  let sign: typeof import("@codefox/shared/contracts/culpeo-fennec.ts").signCulpeoRequest;
  let lookup: typeof import("@/app/api/integrations/culpeo/lookup/route").POST;
  let lead: typeof import("@/app/api/integrations/culpeo/lead/route").POST;
  let NextRequest: typeof import("next/server").NextRequest;

  let hugo: string;
  const stamp = Date.now().toString(36);
  const address = (who: string) => `${who}-${stamp}@acme.test`;

  const post = async (path: string, body: Json) => {
    const raw = JSON.stringify(body);
    const route = path.endsWith("lookup") ? lookup : lead;
    const res = await route(new NextRequest(`http://localhost${path}`, {
      method: "POST", body: raw,
      headers: { ...sign(raw, SECRET), "x-forwarded-for": `10.6.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
    }));
    return { status: res.status, body: (await res.json()) as Json };
  };
  const press = (over: Json = {}) => {
    const conversationId = (over.conversationId as string | undefined) ?? crypto.randomUUID();
    return post("/api/integrations/culpeo/lead", {
      conversationId,
      conversationUrl: `https://agent.test.invalid/inbox?conversation=${conversationId}`,
      name: "Thandi Nkosi",
      email: address("thandi"),
      company: "Nkosi Freight",
      message: "Do you ship to Durban?",
      staffEmail: null,
      ...over,
    });
  };

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, and } = await import("drizzle-orm"));
    ({ signCulpeoRequest: sign } = await import("@codefox/shared/contracts/culpeo-fennec.ts"));
    ({ POST: lookup } = await import("@/app/api/integrations/culpeo/lookup/route"));
    ({ POST: lead } = await import("@/app/api/integrations/culpeo/lead/route"));
    ({ NextRequest } = await import("next/server"));

    hugo = newId("usr");
    await db.insert(schema.users).values({ id: hugo, email: `hugo-${stamp}@codefox.test`, name: "Hugo", role: "member" });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  describe("the lookup", () => {
    it("answers nobody for an address Fennec does not have", async () => {
      expect(await post("/api/integrations/culpeo/lookup", { email: address("nobody") })).toEqual({ status: 200, body: { matches: [] } });
    });

    it("names the contact, their company and their lead's stage, linking the lead", async () => {
      const made = await press({ email: address("lookup"), name: "Lulu Look" });
      const { body } = await post("/api/integrations/culpeo/lookup", { email: address("LOOKUP").toUpperCase() });
      expect(body.matches).toEqual([{
        contactId: made.body.contactId, name: "Lulu Look", company: "Nkosi Freight", companyId: expect.any(String), deal: null,
        lead: { status: expect.any(String) }, url: `https://crm.test.invalid/leads/${made.body.leadId}`,
      }]);
    });

    it("says the open deal and its stage first, linking the deal", async () => {
      const made = await press({ email: address("deal"), name: "Dee Deal" });
      const [stage] = await db.select().from(schema.pipelineStages).limit(1);
      const dealId = newId("dl");
      await db.insert(schema.deals).values({ id: dealId, pipelineId: stage!.pipelineId, stageId: stage!.id, contactId: made.body.contactId as string,
        title: "Nkosi fleet", status: "open" });
      const { body } = await post("/api/integrations/culpeo/lookup", { email: address("deal") });
      expect(body.matches).toEqual([expect.objectContaining({ deal: { title: "Nkosi fleet", stage: stage!.name }, lead: null,
        url: `https://crm.test.invalid/deals/${dealId}` })]);
    });

    it("leaves an archived contact out", async () => {
      await db.insert(schema.contacts).values({ id: newId("ct"), firstName: "Gone", lastName: "Away", email: address("gone"),
        normalizedEmail: address("gone"), archivedAt: new Date() });
      expect((await post("/api/integrations/culpeo/lookup", { email: address("gone") })).body).toEqual({ matches: [] });
    });
  });

  describe("Add as a lead", () => {
    it("opens an inbound lead with the first message, a trace back to the chat and an audit row", async () => {
      const conversationId = crypto.randomUUID();
      const { status, body } = await press({ conversationId, email: address("new") });
      expect(status).toBe(200);
      expect(body).toMatchObject({ created: true, url: `https://crm.test.invalid/leads/${body.leadId}` });
      const [row] = await db.select().from(schema.leads).where(eq(schema.leads.id, body.leadId as string));
      expect(row).toMatchObject({ source: "website", sourceDetail: "culpeo-chat", message: "Do you ship to Durban?", ownerId: null });
      const trace = (await db.select().from(schema.activities).where(eq(schema.activities.contactId, body.contactId as string)))
        .find((a) => (a.payload as Json | null)?.source === "culpeo");
      expect(trace).toMatchObject({ title: "From a Culpeo chat", payload: { source: "culpeo", leadId: body.leadId, conversationId,
        url: `https://agent.test.invalid/inbox?conversation=${conversationId}` } });
      const audit = await db.select().from(schema.auditEvents)
        .where(and(eq(schema.auditEvents.action, "lead.from_culpeo"), eq(schema.auditEvents.entityId, body.leadId as string)));
      expect(audit).toHaveLength(1);
    });

    it("answers the same lead on a second press for the same conversation, and writes nothing twice", async () => {
      const conversationId = crypto.randomUUID();
      const first = await press({ conversationId, email: address("twice") });
      const [second, third] = await Promise.all([press({ conversationId, email: address("twice") }), press({ conversationId, email: address("twice") })]);
      for (const again of [second, third]) expect(again.body).toEqual({ ...first.body, created: false });
      const leads = await db.select().from(schema.leads).where(eq(schema.leads.contactId, first.body.contactId as string));
      expect(leads).toHaveLength(1);
      const traces = (await db.select().from(schema.activities).where(eq(schema.activities.contactId, first.body.contactId as string)))
        .filter((a) => (a.payload as Json | null)?.source === "culpeo");
      expect(traces).toHaveLength(1);
    });

    it("attaches to the person already here by that email, never a second contact", async () => {
      const contactId = newId("ct");
      await db.insert(schema.contacts).values({ id: contactId, firstName: "Existing", lastName: "Person", email: address("known"),
        normalizedEmail: address("known") });
      const { body } = await press({ email: address("known"), name: "Somebody Else" });
      expect(body.contactId).toBe(contactId);
      const people = await db.select().from(schema.contacts).where(eq(schema.contacts.normalizedEmail, address("known")));
      expect(people).toHaveLength(1);
    });

    it("folds a second conversation from someone with a lead still being worked onto that lead", async () => {
      const first = await press({ email: address("fold") });
      const second = await press({ email: address("fold"), message: "Following up" });
      expect(second.body).toMatchObject({ leadId: first.body.leadId, created: false });
    });

    it("gives the lead to the Fennec user with the presser's email, and nobody otherwise", async () => {
      const owned = await press({ email: address("owned"), staffEmail: `HUGO-${stamp}@codefox.test` });
      const [row] = await db.select().from(schema.leads).where(eq(schema.leads.id, owned.body.leadId as string));
      expect(row!.ownerId).toBe(hugo);
      const [audit] = await db.select().from(schema.auditEvents)
        .where(and(eq(schema.auditEvents.action, "lead.from_culpeo"), eq(schema.auditEvents.entityId, owned.body.leadId as string)));
      expect(audit!.actorUserId).toBe(hugo);

      const stranger = await press({ email: address("unowned"), staffEmail: "nobody@elsewhere.test" });
      const [other] = await db.select().from(schema.leads).where(eq(schema.leads.id, stranger.body.leadId as string));
      expect(other!.ownerId).toBeNull();
    });
  });
});
