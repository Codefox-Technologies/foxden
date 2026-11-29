import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

describe("partners (convert) integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let userId: string;
  let brandId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    userId = newId("usr");
    brandId = newId("br");
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: "Partner Owner",
      role: "admin",
    });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Test Brand" });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("converts a partner lead into a Partner with its terms, idempotently", async () => {
    const { createPartnerLead, convertPartnerLead } = await import(
      "@/modules/partner-leads/service"
    );
    const { eq } = await import("drizzle-orm");

    const { partnerLeadId } = await db.transaction((tx) =>
      createPartnerLead(tx, {
        firstName: "Sami",
        email: `sami-${newId("x")}@example.com`,
        companyName: "Atlas Freight",
        brandId,
        partnershipNature: "Logistics reseller",
        location: "EU",
        ownerId: userId,
      }),
    );

    const partnerId = await db.transaction((tx) =>
      convertPartnerLead(tx, {
        partnerLeadId,
        terms: {
          name: "Atlas Freight — logistics",
          partnershipNature: "Logistics reseller for EU",
          commissionPct: "12.5",
          agreementSigned: true,
          agreementSignedAt: "2026-08-06",
          agreementUrl: "https://example.com/agreement.pdf",
          agreementNotes: "Countersigned",
        },
        actorUserId: userId,
      }),
    );

    const partner = (
      await db.select().from(schema.partners).where(eq(schema.partners.id, partnerId))
    )[0]!;
    expect(partner.name).toBe("Atlas Freight — logistics");
    expect(Number(partner.commissionPct)).toBe(12.5);
    expect(partner.agreementSigned).toBe(true);
    expect(partner.agreementSignedAt).toBe("2026-08-06");
    expect(partner.status).toBe("active"); // a signed agreement starts it active
    expect(partner.partnerLeadId).toBe(partnerLeadId);
    expect(partner.location).toBe("EU"); // carried over from the lead
    expect(partner.ownerId).toBe(userId);

    const lead = (
      await db.select().from(schema.partnerLeads).where(eq(schema.partnerLeads.id, partnerLeadId))
    )[0]!;
    expect(lead.status).toBe("converted");
    expect(lead.convertedPartnerId).toBe(partnerId);

    // Idempotent: converting again returns the same Partner, no duplicate.
    const again = await db.transaction((tx) =>
      convertPartnerLead(tx, {
        partnerLeadId,
        terms: { name: "dup" },
        actorUserId: userId,
      }),
    );
    expect(again).toBe(partnerId);
  });

  it("starts pending when no signed agreement, and refuses a disqualified lead", async () => {
    const { createPartnerLead, disqualifyPartnerLead, convertPartnerLead } = await import(
      "@/modules/partner-leads/service"
    );
    const { eq } = await import("drizzle-orm");

    // Unsigned → pending.
    const { partnerLeadId: pendingLead } = await db.transaction((tx) =>
      createPartnerLead(tx, {
        firstName: "Pending",
        email: `pending-${newId("x")}@example.com`,
        brandId,
        ownerId: userId,
      }),
    );
    const pendingPartnerId = await db.transaction((tx) =>
      convertPartnerLead(tx, {
        partnerLeadId: pendingLead,
        terms: { name: "Pending partner" },
        actorUserId: userId,
      }),
    );
    const pendingPartner = (
      await db.select().from(schema.partners).where(eq(schema.partners.id, pendingPartnerId))
    )[0]!;
    expect(pendingPartner.status).toBe("pending");

    // Disqualified → can't convert.
    const { partnerLeadId: deadLead } = await db.transaction((tx) =>
      createPartnerLead(tx, {
        firstName: "Dead",
        email: `dead-${newId("x")}@example.com`,
        brandId,
      }),
    );
    await db.transaction((tx) =>
      disqualifyPartnerLead(tx, { partnerLeadId: deadLead, reason: "spam", actorUserId: userId }),
    );
    await expect(
      db.transaction((tx) =>
        convertPartnerLead(tx, {
          partnerLeadId: deadLead,
          terms: { name: "nope" },
          actorUserId: userId,
        }),
      ),
    ).rejects.toThrow();
  });

  it("CSV import dedups: re-importing the same list creates no duplicate Partner", async () => {
    const { commitPartnersImport } = await import("@/modules/partners/import");
    const { parseCsv, guessMapping } = await import("@/modules/capture/csv");

    const email = `imp-${newId("x")}@example.com`;
    const csv = `Name,Email,Company,Commission %\nZara Bou,${email},Bou Trading,10`;
    const rows = parseCsv(csv);
    const headers = rows[0]!;
    const mapping = guessMapping(headers);
    const data = rows.slice(1);

    const first = await db.transaction((tx) =>
      commitPartnersImport(tx, headers, data, mapping, brandId, userId),
    );
    expect(first).toMatchObject({ created: 1, deduped: 0 });

    // Same list again → same contact (email dedup) → existing Partner found → deduped.
    const second = await db.transaction((tx) =>
      commitPartnersImport(tx, headers, data, mapping, brandId, userId),
    );
    expect(second).toMatchObject({ created: 0, deduped: 1 });
  });

  it("persists + clears an uploaded signed-agreement file", async () => {
    const { createOrMergeContact } = await import("@/modules/contacts/service");
    const { createPartner, updatePartner } = await import("@/modules/partners/service");
    const { getPartnerDetail } = await import("@/modules/partners/repository");

    const { contactId } = await db.transaction((tx) =>
      createOrMergeContact(
        tx,
        { firstName: "Doc", lastName: "Ument", email: `doc-${newId("x")}@example.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: userId },
      ),
    );
    const { partnerId } = await db.transaction((tx) =>
      createPartner(tx, { contactId, brandId, name: "Doc Partner", actorUserId: userId }),
    );

    await db.transaction((tx) =>
      updatePartner(
        tx,
        partnerId,
        {
          agreementFileName: "nda.pdf",
          agreementStoredName: "pagr_deadbeef.pdf",
          agreementContentType: "application/pdf",
          agreementSizeBytes: 2048,
        },
        userId,
      ),
    );
    const withFile = await getPartnerDetail(db, partnerId);
    expect(withFile?.partner.agreementFileName).toBe("nda.pdf");
    expect(withFile?.partner.agreementStoredName).toBe("pagr_deadbeef.pdf");
    expect(withFile?.partner.agreementSizeBytes).toBe(2048);

    await db.transaction((tx) =>
      updatePartner(
        tx,
        partnerId,
        {
          agreementFileName: null,
          agreementStoredName: null,
          agreementContentType: null,
          agreementSizeBytes: null,
        },
        userId,
      ),
    );
    const cleared = await getPartnerDetail(db, partnerId);
    expect(cleared?.partner.agreementStoredName).toBeNull();
    expect(cleared?.partner.agreementFileName).toBeNull();
  });

  // The on-disk name is how the uploads route finds the file, and means nothing
  // to an agent. get_partner always dropped it; list_partners handed it out.
  it("keeps the agreement's on-disk name off both MCP partner reads", async () => {
    const { createOrMergeContact } = await import("@/modules/contacts/service");
    const { createPartner, updatePartner } = await import("@/modules/partners/service");
    const { crm } = await import("@/mcp/runtime");

    const name = `Filed Partner ${newId("x")}`;
    const { contactId } = await db.transaction((tx) =>
      createOrMergeContact(
        tx,
        { firstName: "Filed", lastName: "Away", email: `filed-${newId("x")}@example.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: userId },
      ),
    );
    const { partnerId } = await db.transaction((tx) =>
      createPartner(tx, { contactId, brandId, name, actorUserId: userId }),
    );
    await db.transaction((tx) =>
      updatePartner(tx, partnerId, { agreementFileName: "nda.pdf", agreementStoredName: "pagr_cafebabe.pdf" }, userId),
    );

    const { rows } = await crm.listPartners({ query: name });
    expect(rows).toHaveLength(1);
    for (const row of [rows[0]!, (await crm.getPartner(partnerId))!]) {
      expect(row.partner).not.toHaveProperty("agreementStoredName");
      expect(row.partner).toMatchObject({ agreementFileName: "nda.pdf", hasAgreementFile: true });
    }
  });

  it("finds a partner by their contact's surname and email, not just the first name", async () => {
    const { createOrMergeContact } = await import("@/modules/contacts/service");
    const { createPartner } = await import("@/modules/partners/service");
    const { listPartners } = await import("@/modules/partners/repository");

    const tag = newId("x").slice(-8);
    const email = `karim-${tag}@atlasfreight.example`;
    const { contactId } = await db.transaction((tx) =>
      createOrMergeContact(
        tx,
        {
          firstName: "Karim",
          lastName: `Meziane${tag}`,
          email,
          companyName: `Atlas Freight ${tag}`,
          preferredLanguage: "en",
          source: "manual",
        },
        { actorUserId: userId },
      ),
    );
    const { partnerId } = await db.transaction((tx) =>
      createPartner(tx, { contactId, brandId, name: `Atlas Freight ${tag}`, actorUserId: userId }),
    );

    // Surname and email used to return nothing at all, so the list rendered its
    // empty state and the partner read as deleted rather than as not-matched.
    for (const q of [`Meziane${tag}`, email, "Karim", `Atlas Freight ${tag}`]) {
      const found = (await listPartners(db, { query: q, limit: 200 })).rows;
      expect(found.map((r) => r.partner.id), `searching ${q}`).toContain(partnerId);
    }

    // And still does not match everything.
    expect(
      (await listPartners(db, { query: `no-such-partner-${tag}`, limit: 200 })).rows,
    ).toHaveLength(0);
  });

  it("round-trips the payment profile (start date, reference, notes) through service, export and CSV import", async () => {
    const { createOrMergeContact } = await import("@/modules/contacts/service");
    const { createPartner, updatePartner } = await import("@/modules/partners/service");
    const { getPartnerDetail, listPartners } = await import("@/modules/partners/repository");
    const { partnersToCsv } = await import("@/modules/partners/export");
    const { commitPartnersImport } = await import("@/modules/partners/import");
    const { parseCsv, guessMapping } = await import("@/modules/capture/csv");

    // 1) created with the payment profile, read back.
    const { contactId } = await db.transaction((tx) =>
      createOrMergeContact(
        tx,
        { firstName: "Pay", lastName: "Ment", email: `pay-${newId("x")}@example.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: userId },
      ),
    );
    const { partnerId } = await db.transaction((tx) =>
      createPartner(tx, {
        contactId,
        brandId,
        name: "Pay Partner",
        startDate: "2026-07-01",
        paymentReference: "PAY-EU-01",
        paymentNotes: "EUR; invoice month end",
        actorUserId: userId,
      }),
    );
    const created = await getPartnerDetail(db, partnerId);
    expect(created?.partner.startDate).toBe("2026-07-01");
    expect(created?.partner.paymentReference).toBe("PAY-EU-01");
    expect(created?.partner.paymentNotes).toBe("EUR; invoice month end");

    // 2) edited, and a blank clears to null.
    await db.transaction((tx) =>
      updatePartner(
        tx,
        partnerId,
        { paymentReference: "PAY-EU-02", startDate: "" },
        userId,
      ),
    );
    const edited = await getPartnerDetail(db, partnerId);
    expect(edited?.partner.paymentReference).toBe("PAY-EU-02");
    expect(edited?.partner.startDate).toBeNull();
    expect(edited?.partner.paymentNotes).toBe("EUR; invoice month end"); // untouched

    // 3) export carries the new columns.
    const csvOut = partnersToCsv((await listPartners(db, { limit: 200 })).rows);
    const header = csvOut.split(/\r?\n/)[0]!;
    expect(header).toContain("Start date");
    expect(header).toContain("Payment reference");
    expect(header).toContain("Payment notes");
    expect(csvOut).toContain("PAY-EU-02");

    // 4) CSV import reads Start date / Payment reference / Payment notes columns.
    const email = `imp-pay-${newId("x")}@example.com`;
    const csvIn = `Name,Email,Company,Start date,Payment reference,Payment notes\nImp Pay,${email},Imp Co,2026-06-15,IMP-REF-9,net-30`;
    const rows = parseCsv(csvIn);
    const headers = rows[0]!;
    const mapping = guessMapping(headers);
    const res = await db.transaction((tx) =>
      commitPartnersImport(tx, headers, rows.slice(1), mapping, brandId, userId),
    );
    expect(res).toMatchObject({ created: 1 });
    const imported = (await listPartners(db, { limit: 200 })).rows.find((r) => r.email === email);
    expect(imported?.partner.startDate).toBe("2026-06-15");
    expect(imported?.partner.paymentReference).toBe("IMP-REF-9");
    expect(imported?.partner.paymentNotes).toBe("net-30");
  });

  it("round-trips partner kind through service, export and CSV import (Bastian #4)", async () => {
    const { createOrMergeContact } = await import("@/modules/contacts/service");
    const { createPartner } = await import("@/modules/partners/service");
    const { getPartnerDetail, listPartners } = await import("@/modules/partners/repository");
    const { partnersToCsv } = await import("@/modules/partners/export");
    const { commitPartnersImport } = await import("@/modules/partners/import");
    const { parseCsv, guessMapping } = await import("@/modules/capture/csv");

    // 1) default is referral; an explicit kind is stored.
    const { contactId } = await db.transaction((tx) =>
      createOrMergeContact(
        tx,
        { firstName: "Kd", lastName: "Def", email: `kd-${newId("x")}@example.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: userId },
      ),
    );
    const { partnerId: defId } = await db.transaction((tx) =>
      createPartner(tx, { contactId, brandId, name: "Kind Default", actorUserId: userId }),
    );
    expect((await getPartnerDetail(db, defId))?.partner.kind).toBe("referral");

    const { contactId: c2 } = await db.transaction((tx) =>
      createOrMergeContact(
        tx,
        { firstName: "Kd", lastName: "Tech", email: `kt-${newId("x")}@example.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: userId },
      ),
    );
    const { partnerId: techId } = await db.transaction((tx) =>
      createPartner(tx, { contactId: c2, brandId, name: "Kind Tech", kind: "technology", actorUserId: userId }),
    );
    expect((await getPartnerDetail(db, techId))?.partner.kind).toBe("technology");

    // 2) export carries the Kind column.
    const csvOut = partnersToCsv((await listPartners(db, { limit: 200 })).rows);
    expect(csvOut.split(/\r?\n/)[0]!).toContain("Kind");

    // 3) CSV import reads a Kind column (case-insensitive); unknown/blank → referral.
    const emailD = `imp-del-${newId("x")}@example.com`;
    const emailB = `imp-blank-${newId("x")}@example.com`;
    const csvIn = `Name,Email,Kind\nImp Del,${emailD},Delivery\nImp Blank,${emailB},`;
    const rows = parseCsv(csvIn);
    const headers = rows[0]!;
    const mapping = guessMapping(headers);
    await db.transaction((tx) =>
      commitPartnersImport(tx, headers, rows.slice(1), mapping, brandId, userId),
    );
    const all = (await listPartners(db, { limit: 200 })).rows;
    expect(all.find((r) => r.email === emailD)?.partner.kind).toBe("delivery");
    expect(all.find((r) => r.email === emailB)?.partner.kind).toBe("referral");
  });
});
