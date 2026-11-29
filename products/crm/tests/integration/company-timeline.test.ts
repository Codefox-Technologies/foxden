import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

describe("company activity timeline", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let timelineFor: typeof import("@/modules/activities/service").timelineFor;
  let companyId: string;
  let includedIds: string[];
  let excludedIds: string[];

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ timelineFor } = await import("@/modules/activities/service"));

    const otherCompanyId = newId("cmp");
    companyId = newId("cmp");
    const contactId = newId("cnt");
    const otherContactId = newId("cnt");
    const brandId = newId("br");
    const pipelineId = newId("pip");
    const stageId = newId("stg");
    const dealId = newId("dl");
    const otherDealId = newId("dl");

    await db.insert(schema.companies).values([
      { id: companyId, name: `Company ${companyId}` },
      { id: otherCompanyId, name: `Company ${otherCompanyId}` },
    ]);
    await db.insert(schema.contacts).values([
      { id: contactId, companyId, firstName: "Included", lastName: "Contact" },
      { id: otherContactId, companyId: otherCompanyId, firstName: "Other", lastName: "Contact" },
    ]);
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: brandId });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: pipelineId });
    await db.insert(schema.pipelineStages).values({
      id: stageId,
      pipelineId,
      name: "Qualified",
      slug: `qualified-${pipelineId}`,
      position: 0,
    });
    await db.insert(schema.deals).values([
      { id: dealId, pipelineId, stageId, contactId, companyId, title: "Included deal" },
      {
        id: otherDealId,
        pipelineId,
        stageId,
        contactId: otherContactId,
        companyId: otherCompanyId,
        title: "Other deal",
      },
    ]);

    const directCompanyActivityId = newId("act");
    const linkedContactActivityId = newId("act");
    const linkedDealActivityId = newId("act");
    const otherCompanyActivityId = newId("act");
    const otherLinkedActivityId = newId("act");
    includedIds = [directCompanyActivityId, linkedContactActivityId, linkedDealActivityId];
    excludedIds = [otherCompanyActivityId, otherLinkedActivityId];
    await db.insert(schema.activities).values([
      {
        id: directCompanyActivityId,
        kind: "note" as const,
        subjectType: "company" as const,
        subjectId: companyId,
        title: "Direct company activity",
      },
      {
        id: linkedContactActivityId,
        kind: "email_sent" as const,
        subjectType: "contact" as const,
        subjectId: contactId,
        contactId,
        title: "Linked contact activity",
      },
      {
        id: linkedDealActivityId,
        kind: "meeting" as const,
        subjectType: "deal" as const,
        subjectId: dealId,
        dealId,
        title: "Linked deal activity",
      },
      {
        id: otherCompanyActivityId,
        kind: "note" as const,
        subjectType: "company" as const,
        subjectId: otherCompanyId,
        title: "Other company activity",
      },
      {
        id: otherLinkedActivityId,
        kind: "email_sent" as const,
        subjectType: "contact" as const,
        subjectId: otherContactId,
        contactId: otherContactId,
        dealId: otherDealId,
        title: "Other linked activity",
      },
    ]);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("includes direct, contact-linked, and deal-linked activity without leaking another company", async () => {
    const rows = await timelineFor(db, { companyId }, 200);
    const ids = rows.map((row) => row.id);
    expect(ids).toEqual(expect.arrayContaining(includedIds));
    expect(ids).not.toEqual(expect.arrayContaining(excludedIds));
    expect(ids).toHaveLength(includedIds.length);
  });
});
