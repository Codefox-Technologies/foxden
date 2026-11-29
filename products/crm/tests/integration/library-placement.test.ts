import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Where a call belongs (Library's brain, B2): `library.contacts.place` answers, for the outside people on a call,
 * the companies Fennec files them under and each one's open deal, by the rule Fennec's own capture uses for a meeting,
 * and nothing about a contact. Against the real database; Library's side is tested in Library.
 */
describe("the placement lookup Library asks", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let lookups: typeof import("@/modules/library/lookups");
  let contract: typeof import("@codefox/shared/contracts/library-fennec.ts");
  let pipelineId: string;
  let stageId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    lookups = await import("@/modules/library/lookups");
    contract = await import("@codefox/shared/contracts/library-fennec.ts");
    const brandId = newId("br");
    pipelineId = newId("pip");
    stageId = newId("stg");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Placement Brand" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Placement Pipeline" });
    await db.insert(schema.pipelineStages).values({ id: stageId, pipelineId, name: "Proposal", slug: "proposal", position: 0 });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  async function company(name: string) {
    const id = newId("cmp");
    await db.insert(schema.companies).values({ id, name });
    return id;
  }

  async function contact(companyId: string | null) {
    const id = newId("cnt");
    const email = `person-${id.slice(-8).toLowerCase()}@client.example`;
    await db.insert(schema.contacts).values({ id, firstName: "Ana", lastName: "Lopez", email, normalizedEmail: email, source: "outbound", companyId });
    return { id, email };
  }

  async function deal(contactId: string, companyId: string, status: "open" | "won" = "open") {
    const id = newId("dl");
    await db.insert(schema.deals).values({ id, pipelineId, stageId, contactId, companyId, status, title: `Renewal ${id.slice(-4)}` });
    return id;
  }

  const place = (emails: string[]) =>
    lookups.answerLookup(db, contract.buildLibraryLookup({ type: "library.contacts.place", orgId: "org_placement_test", id: newId("lku"), emails }));

  it("answers each company once, with the open deal of the first person on it who has one", async () => {
    const northwind = await company("Northwind");
    const acme = await company("Acme");
    const ana = await contact(northwind);
    const bo = await contact(northwind);
    const cy = await contact(acme);
    const open = await deal(bo.id, northwind);
    await deal(cy.id, acme, "won");
    const answer = await place([ana.email.toUpperCase(), bo.email, cy.email, "nobody@unknown.example"]);
    expect(contract.fennecPlacementAnswerSchema.parse(answer)).toEqual({
      companies: [
        { id: northwind, name: "Northwind", deal: { id: open, title: expect.stringMatching(/^Renewal /), stage: "Proposal" } },
        { id: acme, name: "Acme", deal: null },
      ],
    });
  });

  it("leaves out a person with no company, and knows nobody it was not told", async () => {
    const loner = await contact(null);
    expect(await place([loner.email])).toEqual({ companies: [] });
    expect(await place(["stranger@elsewhere.example"])).toEqual({ companies: [] });
  });

  it("says nothing about the people: no contact id, name or address in the answer", async () => {
    const id = await company("Globex");
    const person = await contact(id);
    const answer = JSON.stringify(await place([person.email]));
    expect(answer).not.toContain(person.id);
    expect(answer).not.toContain(person.email);
    expect(answer).not.toContain("Lopez");
  });

  it("places a phone call by the contact Cape holds its other party as, by the same rule (H14)", async () => {
    const initech = await company("Initech");
    const dee = await contact(initech);
    const open = await deal(dee.id, initech);
    const byId = await lookups.answerLookup(db, contract.buildLibraryLookup({ type: "library.contacts.place", orgId: "org_placement_test", id: newId("lku"), emails: [], contactIds: [dee.id] }));
    expect(byId).toEqual({ companies: [{ id: initech, name: "Initech", deal: { id: open, title: expect.stringMatching(/^Renewal /), stage: "Proposal" } }] });
    // An id Fennec never gave, or a contact with no company, places nothing; and the answer names no contact.
    const loner = await contact(null);
    expect(await lookups.answerLookup(db, contract.buildLibraryLookup({ type: "library.contacts.place", orgId: "org_placement_test", id: newId("lku"), emails: [], contactIds: ["cnt_nobody", loner.id] }))).toEqual({ companies: [] });
    expect(JSON.stringify(byId)).not.toContain(dee.id);
  });
});
