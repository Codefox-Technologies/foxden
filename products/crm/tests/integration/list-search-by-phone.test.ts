import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Searching a list by the number somebody rang from.
 *
 * Reported by Bastian: pasting a missed caller's number into the
 * Leads search returned an empty list, though the lead was right there with
 * that number on it. The palette had matched numbers for months; the list
 * pages never did, and Leads — the one a callback starts from — did not look
 * at a phone column at all.
 *
 * Both directions matter and they fail differently, so both are fixtured:
 *
 * - **stored national, searched international** — the CloudTalk case. Jonah's
 *   Mobile reads `082 …`; the missed call hands you `+27 82 …`.
 * - **stored international, searched national** — the import case. Dara's
 *   Mobile arrived in E.164; a rep types the local form off a signature.
 *
 * A **UAE landline** is fixtured too, because the trap is not symmetric: its
 * national significant number is eight digits, so any rule reaching a fixed
 * nine digits back into an international query lands inside the country code
 * and matches nothing. `PHONE_REGION` defaults to AE, and a company has no
 * normalized column to fall back on.
 *
 * The matching is SQL, so only a real database can say whether it finds
 * anything.
 */
describe("list search by phone", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let lists: {
    leads: typeof import("@/modules/leads/repository").listLeads;
    contacts: typeof import("@/modules/contacts/repository").listContacts;
    companies: typeof import("@/modules/companies/repository").listCompanies;
    partners: typeof import("@/modules/partners/repository").listPartners;
    partnerLeads: typeof import("@/modules/partner-leads/repository").listPartnerLeads;
  };

  const tag = `ph${Date.now().toString(36)}`;
  // `contacts.normalized_phone` carries a unique index and every assertion is
  // an exact match against a shared database, so the randomness sits inside
  // the subscriber digits, not only in the names.
  const pick = () => String(Math.floor(Math.random() * 9000000) + 1000000);
  const sub = pick();
  const national = (prefix: string, digits: string) => `${prefix} ${digits.slice(0, 3)} ${digits.slice(3)}`;
  const intl = (n: string, cc: string) => `+${cc}${n.replace(/\D/g, "").slice(1)}`;

  const jonah = { national: national("082", sub), e164: "" };
  jonah.e164 = intl(jonah.national, "27");
  // A second subscriber differing only in the prefix — searching one must not
  // return the other, which is the wrong-person callback this exists to stop.
  const kira = { national: national("083", sub), e164: "" };
  kira.e164 = intl(kira.national, "27");
  const direct = { national: national("010", pick()), e164: "" };
  direct.e164 = intl(direct.national, "27");
  const hq = { national: national("021", pick()), e164: "" };
  hq.e164 = intl(hq.national, "27");
  // Eight significant digits: 1-digit area + 7 subscriber.
  const uae = { national: `04 ${pick().slice(0, 3)} ${pick().slice(0, 4)}`, e164: "" };
  uae.e164 = intl(uae.national, "971");
  const imported = { e164: `+2771${pick()}`, national: "" };
  imported.national = `0${imported.e164.slice(3)}`;
  const partnerLine = { e164: `+2773${pick()}`, national: "" };
  partnerLine.national = `0${partnerLine.e164.slice(3)}`;

  const ids = {
    brand: newId("br"),
    company: newId("co"),
    jonah: newId("cnt"),
    dara: newId("cnt"),
    kira: newId("cnt"),
    lead: newId("lead"),
    dustinLead: newId("lead"),
    partnerContact: newId("cnt"),
    partner: newId("prt"),
    plContact: newId("cnt"),
    partnerLead: newId("pl"),
  };

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    lists = {
      leads: (await import("@/modules/leads/repository")).listLeads,
      contacts: (await import("@/modules/contacts/repository")).listContacts,
      companies: (await import("@/modules/companies/repository")).listCompanies,
      partners: (await import("@/modules/partners/repository")).listPartners,
      partnerLeads: (await import("@/modules/partner-leads/repository")).listPartnerLeads,
    };

    await db.insert(schema.brands).values({ id: ids.brand, slug: ids.brand, name: "Phone Brand" });
    await db
      .insert(schema.companies)
      .values({ id: ids.company, name: `Westmarch Insurance ${tag}`, phone: uae.national });

    await db.insert(schema.contacts).values([
      {
        id: ids.jonah,
        firstName: "Jonah",
        lastName: tag,
        email: `jonah.${tag}@westmarch.example`,
        phone: jonah.national,
        normalizedPhone: jonah.e164,
        directPhone: direct.national,
        hqPhone: hq.national,
        companyId: ids.company,
      },
      {
        // Stored international — the direction a national-form search must reach.
        id: ids.dara,
        firstName: "Dara",
        lastName: tag,
        phone: imported.e164,
        normalizedPhone: imported.e164,
      },
      { id: ids.kira, firstName: "Kira", lastName: tag, phone: kira.national, normalizedPhone: kira.e164 },
    ]);
    await db.insert(schema.leads).values([
      { id: ids.lead, contactId: ids.jonah, companyId: ids.company, brandId: ids.brand },
      { id: ids.dustinLead, contactId: ids.dara, brandId: ids.brand },
    ]);

    await db
      .insert(schema.contacts)
      .values({ id: ids.partnerContact, firstName: "Rania", lastName: tag, directPhone: partnerLine.national });
    await db.insert(schema.partners).values({
      id: ids.partner,
      brandId: ids.brand,
      name: `Westmarch Referrals ${tag}`,
      contactId: ids.partnerContact,
    });

    await db
      .insert(schema.contacts)
      .values({ id: ids.plContact, firstName: "Jack", lastName: tag, phone: partnerLine.e164 });
    await db
      .insert(schema.partnerLeads)
      .values({ id: ids.partnerLead, brandId: ids.brand, contactId: ids.plContact });
  });

  afterAll(async () => {
    await db.delete(schema.partnerLeads).where(eq(schema.partnerLeads.id, ids.partnerLead));
    await db.delete(schema.partners).where(eq(schema.partners.id, ids.partner));
    for (const id of [ids.lead, ids.dustinLead]) {
      await db.delete(schema.leads).where(eq(schema.leads.id, id));
    }
    for (const id of [ids.jonah, ids.dara, ids.kira, ids.partnerContact, ids.plContact]) {
      await db.delete(schema.contacts).where(eq(schema.contacts.id, id));
    }
    await db.delete(schema.companies).where(eq(schema.companies.id, ids.company));
    await db.delete(schema.brands).where(eq(schema.brands.id, ids.brand));
  });

  it("finds the lead by the number that rang, from either side", async () => {
    for (const query of [jonah.e164, `+27 ${jonah.national.slice(1)}`, jonah.national]) {
      const { rows, total } = await lists.leads(db, { query });
      expect(rows.map((r) => r.lead.id), query).toEqual([ids.lead]);
      // The header count runs its own query against the same joins.
      expect(total, query).toBe(1);
    }
  });

  it("finds a record stored in E.164 by the local number a rep types", async () => {
    for (const query of [imported.national, imported.e164]) {
      const { rows } = await lists.leads(db, { query });
      expect(rows.map((r) => r.lead.id), query).toEqual([ids.dustinLead]);
      const people = await lists.contacts(db, { query });
      expect(people.rows.map((r) => r.contact.id), query).toEqual([ids.dara]);
    }
  });

  it("finds the contact, and still finds them by email", async () => {
    for (const query of [jonah.e164, jonah.national]) {
      const { rows } = await lists.contacts(db, { query });
      expect(rows.map((r) => r.contact.id), query).toEqual([ids.jonah]);
    }
    const byEmail = await lists.contacts(db, { query: `jonah.${tag}@westmarch.example` });
    expect(byEmail.rows.map((r) => r.contact.id)).toEqual([ids.jonah]);
  });

  it("finds a UAE landline, whose national number is shorter than a nine-digit tail", async () => {
    for (const query of [uae.e164, uae.national]) {
      const rows = await lists.companies(db, { query });
      expect(rows.map((c) => c.company.id), query).toEqual([ids.company]);
    }
  });

  it("finds someone by their Direct line and by their HQ switchboard", async () => {
    for (const query of [direct.national, direct.e164, hq.national, hq.e164]) {
      const { rows } = await lists.contacts(db, { query });
      expect(rows.map((r) => r.contact.id), query).toEqual([ids.jonah]);
      const leads = await lists.leads(db, { query });
      expect(leads.rows.map((r) => r.lead.id), query).toEqual([ids.lead]);
    }
  });

  it("finds the partner by its contact's direct line, either way round", async () => {
    for (const query of [partnerLine.e164, partnerLine.national]) {
      const { rows } = await lists.partners(db, { query });
      expect(rows.map((p) => p.partner.id), query).toEqual([ids.partner]);
    }
  });

  it("finds a partnership lead, which its placeholder promises", async () => {
    for (const query of [partnerLine.e164, partnerLine.national]) {
      const { rows } = await lists.partnerLeads(db, { query });
      expect(rows.map((r) => r.partnerLead.id), query).toEqual([ids.partnerLead]);
    }
  });

  it("does not return a different subscriber that merely shares a tail", async () => {
    // Jonah and Kira differ only in the prefix: 082 against 083.
    const { rows } = await lists.contacts(db, { query: jonah.e164 });
    expect(rows.map((r) => r.contact.id)).toEqual([ids.jonah]);
    const other = await lists.contacts(db, { query: kira.e164 });
    expect(other.rows.map((r) => r.contact.id)).toEqual([ids.kira]);
  });

  it("finds a person by the whole name typed, first and last together", async () => {
    // Each name column alone held one word of it, so "Jonah <tag>" found nobody on any list.
    const leads = await lists.leads(db, { query: `jonah ${tag}` });
    expect(leads.rows.map((r) => r.lead.id)).toEqual([ids.lead]);
    const people = await lists.contacts(db, { query: `Dara ${tag}` });
    expect(people.rows.map((r) => r.contact.id)).toEqual([ids.dara]);
    const partners = await lists.partners(db, { query: `Rania ${tag}` });
    expect(partners.rows.map((r) => r.partner.id)).toEqual([ids.partner]);
    const partnerLeads = await lists.partnerLeads(db, { query: `Jack ${tag}` });
    expect(partnerLeads.rows.map((r) => r.partnerLead.id)).toEqual([ids.partnerLead]);
  });

  it("does not read a query with words in it as a number", async () => {
    // Four digits or more, so only the character guard can reject it.
    const { rows } = await lists.leads(db, { query: `${tag} 2024` });
    expect(rows).toEqual([]);
  });
});
