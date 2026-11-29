import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

// The palette's record search on a real migrated Postgres: the matching lives
// in SQL (ILIKE per word, pg_trgm for typos, digits for phones), so only a
// real database can say whether it finds anything. Every name carries a
// per-run tag so rows other files left in the shared test DB cannot match.
describe("searchRecords", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let search: typeof import("@/modules/search/repository").searchRecords;

  const tag = `zq${Date.now().toString(36)}`;
  // Unique per run (normalized_phone is unique): a local UAE mobile, 058 + 7 digits.
  const local = `058${String(Date.now()).slice(-7)}`;
  const ids = {
    company: newId("co"),
    person: newId("cnt"),
    archived: newId("cnt"),
    brand: newId("br"),
    pipeline: newId("pip"),
    stage: newId("stg"),
    deal: newId("deal"),
    lead: newId("lead"),
  };

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ searchRecords: search } = await import("@/modules/search/repository"));

    await db.insert(schema.brands).values({ id: ids.brand, slug: ids.brand, name: "Search Brand" });
    await db.insert(schema.companies).values({ id: ids.company, name: `Quillbrook Analytics ${tag}`, website: "quillbrook.example" });
    await db.insert(schema.contacts).values([
      {
        id: ids.person,
        firstName: "Saoirse",
        lastName: tag,
        email: `saoirse.${tag}@quillbrook.example`,
        phone: `${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`,
        normalizedPhone: `+971${local.slice(1)}`,
        companyId: ids.company,
      },
      { id: ids.archived, firstName: "Archived", lastName: tag, archivedAt: new Date() },
    ]);
    await db.insert(schema.leads).values({ id: ids.lead, contactId: ids.person, companyId: ids.company, brandId: ids.brand });
  });

  afterAll(async () => {
    await db.delete(schema.deals).where(eq(schema.deals.id, ids.deal));
    await db.delete(schema.leads).where(eq(schema.leads.id, ids.lead));
    for (const id of [ids.person, ids.archived]) {
      await db.delete(schema.contacts).where(eq(schema.contacts.id, id));
    }
    await db.delete(schema.companies).where(eq(schema.companies.id, ids.company));
    await db.delete(schema.brands).where(eq(schema.brands.id, ids.brand)); // cascades the pipeline
  });

  it("needs every word to land, but in any field", async () => {
    const { people } = await search(db, `saoirse quillbrook ${tag}`);
    expect(people.map((p) => p.id)).toEqual([ids.person]);
    expect(people[0]).toMatchObject({ companyName: `Quillbrook Analytics ${tag}`, converted: false, leadId: ids.lead });

    expect((await search(db, `saoirse nobodyinc ${tag}`)).people).toEqual([]);
  });

  it("forgives a typo", async () => {
    const { companies } = await search(db, `Quilbrok Analytcs ${tag}`);
    expect(companies.map((c) => c.id)).toContain(ids.company);
    const { people } = await search(db, `Saorse ${tag}`);
    expect(people.map((p) => p.id)).toEqual([ids.person]);
  });

  it("matches a phone number however it was spaced", async () => {
    const spaced = `${local.slice(1, 3)} ${local.slice(3, 6)}-${local.slice(6)}`;
    for (const typed of [spaced, `+971 ${spaced}`, `${local.slice(0, 3)} ${local.slice(3, 7)}`]) {
      const { people } = await search(db, typed);
      expect(people.map((p) => p.id), typed).toContain(ids.person);
    }
  });

  it("treats ILIKE wildcards as text", async () => {
    // Unescaped, `%%%%` is "anything at all"; escaped, it is four percent signs.
    const { people } = await search(db, "%%%%");
    expect(people).toEqual([]);
  });

  it("leaves archived people out", async () => {
    const { people } = await search(db, `archived ${tag}`);
    expect(people).toEqual([]);
  });

  it("finds an opportunity by its contact's name and marks the person a Contact", async () => {
    await db.insert(schema.pipelines).values({ id: ids.pipeline, brandId: ids.brand, slug: ids.pipeline, name: "Search Pipeline" });
    await db.insert(schema.pipelineStages).values({ id: ids.stage, pipelineId: ids.pipeline, name: "Discovery", slug: "discovery", position: 0 });
    await db.insert(schema.deals).values({
      id: ids.deal,
      pipelineId: ids.pipeline,
      stageId: ids.stage,
      contactId: ids.person,
      companyId: ids.company,
      title: `Dashboards ${tag}`,
      valueCentimes: 1250000n,
    });

    const { deals, people } = await search(db, `saoirse ${tag}`);
    expect(deals.map((d) => d.id)).toEqual([ids.deal]);
    expect(deals[0]).toMatchObject({ stageName: "Discovery", status: "open", valueCentimes: "1250000" });
    expect(people[0]).toMatchObject({ converted: true, openDeals: 1 });
  });

  it("skips partners when the module is off", async () => {
    expect((await search(db, tag, { partners: false })).partners).toEqual([]);
  });

  // The task is still found — tasks are core — and opens its own page either
  // way, which links the partner only while the module is on.
  it("opens a partner's task on its own page whether or not the module is on", async () => {
    const partner = newId("prt");
    const task = newId("tsk");
    await db.insert(schema.partners).values({ id: partner, contactId: ids.person, brandId: ids.brand, name: `Referrer ${tag}` });
    await db.insert(schema.tasks).values({ id: task, title: `Chase the referral ${tag}`, partnerId: partner });
    try {
      const href = async (partners: boolean) =>
        (await search(db, `chase ${tag}`, { partners })).tasks.find((t) => t.id === task)?.href;
      expect(await href(true)).toBe(`/tasks/${task}`);
      expect(await href(false)).toBe(`/tasks/${task}`);
    } finally {
      await db.delete(schema.tasks).where(eq(schema.tasks.id, task));
      await db.delete(schema.partners).where(eq(schema.partners.id, partner));
    }
  });
});
