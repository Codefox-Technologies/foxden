import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

// F-3: reject duplicate contacts/partners. Identity = person AND company; company
// matching across normalize / acronym / trigram / alias; override + flag; tunable
// threshold; partner uniqueness. Runs against a FRESH migrated PG17 (pg_trgm).
// Company names are literal (fuzzy-matched, so a per-run tag would corrupt them);
// the DB is recreated between runs so the fixed emails/phones stay unique.
describe("duplicate rejection (F-3)", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let brandId: string;
  let ownerId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    brandId = newId("br");
    ownerId = newId("usr");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Dedup Brand" });
    await db.insert(schema.users).values({
      id: ownerId,
      email: `${ownerId}@test.local`,
      name: "Dedup Owner",
      role: "admin",
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  const seed = async (
    firstName: string,
    lastName: string,
    companyName: string,
    extra: { email?: string; phone?: string; hqPhone?: string } = {},
  ) => {
    const { createOrMergeContact } = await import("@/modules/contacts/service");
    return db.transaction((tx) =>
      createOrMergeContact(tx, {
        firstName,
        lastName,
        companyName,
        email: extra.email,
        phone: extra.phone,
        hqPhone: extra.hqPhone,
        preferredLanguage: "en",
        source: "manual",
      }),
    );
  };

  it("rejects on the strongest identifiers: same email, same mobile", async () => {
    const { findDuplicate } = await import("@/modules/contacts/dedup");
    await seed("Karim", "Haddad", "First National Bank", {
      email: "karim@fnb.example",
      phone: "+971501110001",
    });
    expect((await findDuplicate(db, { firstName: "Someone", email: "karim@fnb.example" })).verdict).toBe(
      "reject",
    );
    expect((await findDuplicate(db, { firstName: "Someone", phone: "0501110001" })).verdict).toBe(
      "reject",
    );
    // A brand-new person with neither identifier and a new company → ok.
    expect(
      (await findDuplicate(db, { firstName: "Nobody", lastName: "New", companyName: "Nowhere Co" }))
        .verdict,
    ).toBe("ok");
  });

  it("matches company across normalize / acronym / trigram layers", async () => {
    const { findDuplicate } = await import("@/modules/contacts/dedup");
    // Karim @ "First National Bank" seeded above.
    // Layer 1 — exact normalized name.
    expect(
      (await findDuplicate(db, { firstName: "Karim", lastName: "Haddad", companyName: "First National Bank" })).verdict,
    ).toBe("reject");
    // Layer 2 — acronym: "FNB" ↔ "First National Bank".
    expect(
      (await findDuplicate(db, { firstName: "Karim", lastName: "Haddad", companyName: "FNB" })).verdict,
    ).toBe("reject");
    // Same person, DIFFERENT company → allow.
    expect(
      (await findDuplicate(db, { firstName: "Karim", lastName: "Haddad", companyName: "Totally Other Co" })).verdict,
    ).toBe("ok");

    // Layer 3 — trigram. "Larkspur" seeded; "Larkspurr" is 0.727 similar (≥ 0.6 default).
    await seed("Lindiwe", "Dube", "Larkspur");
    expect(
      (await findDuplicate(db, { firstName: "Lindiwe", lastName: "Dube", companyName: "Larkspurr" })).verdict,
    ).toBe("reject");
  });

  it("resolves company aliases (layer 4)", async () => {
    const { findDuplicate } = await import("@/modules/contacts/dedup");
    const { normalizeCompanyName } = await import("@/common/normalize");
    const seeded = await seed("John", "Smith", "Blue Machines Group");
    // Curate: "big blue" is an alias of the Blue Machines company.
    await db.insert(schema.companyAliases).values({
      id: newId("cal"),
      alias: normalizeCompanyName("Big Blue")!,
      companyId: seeded.companyId!,
      createdBy: ownerId,
    });
    expect(
      (await findDuplicate(db, { firstName: "John", lastName: "Smith", companyName: "Big Blue" })).verdict,
    ).toBe("reject");
  });

  it("excludes phone_hq from identity (switchboard is shared)", async () => {
    const { findDuplicate } = await import("@/modules/contacts/dedup");
    await seed("Switch", "Board", "Shared Office", { hqPhone: "+971509990001" });
    // The same number arriving as a MOBILE must not match the HQ number.
    expect(
      (await findDuplicate(db, { firstName: "Different", lastName: "Person", phone: "+971509990001" })).verdict,
    ).toBe("ok");
  });

  it("allows two real people sharing a name at one employer, but flags it", async () => {
    const { findDuplicate } = await import("@/modules/contacts/dedup");
    await seed("Sara", "Khan", "TechCo Solutions", {
      email: "sara1@techco.example",
      phone: "+971502220001",
    });
    // Same name + company, but BOTH email and mobile conflict → allow (flag).
    const v = await findDuplicate(db, {
      firstName: "Sara",
      lastName: "Khan",
      companyName: "TechCo Solutions",
      email: "sara2@techco.example",
      phone: "+971502220002",
    });
    expect(v.verdict).toBe("flag");
  });

  it("throws on reject, and 'create anyway' inserts a fresh row with an override audit", async () => {
    const { createOrMergeContact } = await import("@/modules/contacts/service");
    const { DuplicateContactError } = await import("@/modules/contacts/dedup");
    const { eq, and } = await import("drizzle-orm");
    // A genuine person+company match (the fuzzy case the override exists for): a
    // same-name colleague, different email — the DB email/phone unique indexes
    // make an email/mobile "create anyway" impossible anyway.
    const seeded = await seed("Owner", "Test", "Override Holdings", {
      email: "owner-a@override.example",
    });

    await expect(
      db.transaction((tx) =>
        createOrMergeContact(
          tx,
          { firstName: "Owner", lastName: "Test", companyName: "Override Holdings", email: "owner-b@override.example", preferredLanguage: "en", source: "manual" },
          { onDuplicate: "reject", actorUserId: ownerId },
        ),
      ),
    ).rejects.toBeInstanceOf(DuplicateContactError);

    const created = await db.transaction((tx) =>
      createOrMergeContact(
        tx,
        { firstName: "Owner", lastName: "Test", companyName: "Override Holdings", email: "owner-b@override.example", preferredLanguage: "en", source: "manual" },
        { onDuplicate: "reject", allowDuplicate: true, actorUserId: ownerId },
      ),
    );
    expect(created.created).toBe(true);
    expect(created.contactId).not.toBe(seeded.contactId); // a genuinely new row

    const audit = await db
      .select()
      .from(schema.auditEvents)
      .where(
        and(
          eq(schema.auditEvents.action, "contact.duplicate_override"),
          eq(schema.auditEvents.entityId, created.contactId),
        ),
      );
    expect(audit).toHaveLength(1);
    expect((audit[0]!.after as { matchedContactId: string }).matchedContactId).toBe(seeded.contactId);
  });

  it("cannot 'create anyway' past an email/mobile match — that identity is hard", async () => {
    const { createOrMergeContact } = await import("@/modules/contacts/service");
    const { DuplicateContactError } = await import("@/modules/contacts/dedup");
    await seed("Hard", "Identity", "Hard Co", { email: "hard@id.example" });
    // allowDuplicate is set, but an email match is DB-enforced — it must throw a
    // clean DuplicateContactError, never fall through to a unique-violation crash.
    await expect(
      db.transaction((tx) =>
        createOrMergeContact(
          tx,
          { firstName: "Hard", lastName: "Identity", email: "hard@id.example", preferredLanguage: "en", source: "manual" },
          { onDuplicate: "reject", allowDuplicate: true, actorUserId: ownerId },
        ),
      ),
    ).rejects.toBeInstanceOf(DuplicateContactError);
  });

  it("honours the tunable threshold without a deploy", async () => {
    const { findDuplicate } = await import("@/modules/contacts/dedup");
    const { setCompanyMatchThreshold } = await import("@/modules/contacts/service");
    const { getCompanyMatchThreshold } = await import("@/modules/contacts/repository");
    await seed("Thandi", "Mokoena", "Meridian Trading");
    const probe = { firstName: "Thandi", lastName: "Mokoena", companyName: "Meridyan Trading" };
    // 0.70 similar. Raise the bar above it → allow.
    await db.transaction((tx) => setCompanyMatchThreshold(tx, 0.95, ownerId));
    expect(await getCompanyMatchThreshold(db)).toBe(0.95);
    expect((await findDuplicate(db, probe)).verdict).toBe("ok");
    // Lower it below → reject. Same input, no redeploy.
    await db.transaction((tx) => setCompanyMatchThreshold(tx, 0.5, ownerId));
    expect((await findDuplicate(db, probe)).verdict).toBe("reject");
  });

  it("rejects a second Partner for the same contact + brand", async () => {
    const { createPartner, PartnerExistsError } = await import("@/modules/partners/service");
    const seeded = await seed("Partner", "Person", "Partner Referrals Co");
    await db.transaction((tx) =>
      createPartner(tx, {
        contactId: seeded.contactId,
        companyId: seeded.companyId,
        brandId,
        name: "First Partnership",
        actorUserId: ownerId,
      }),
    );
    await expect(
      db.transaction((tx) =>
        createPartner(tx, {
          contactId: seeded.contactId,
          companyId: seeded.companyId,
          brandId,
          name: "Second Partnership",
          actorUserId: ownerId,
        }),
      ),
    ).rejects.toBeInstanceOf(PartnerExistsError);
  });
});
