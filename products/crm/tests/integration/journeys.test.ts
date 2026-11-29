import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * End-to-end CRM journeys through the real service/DB stack (no browser):
 * inbound lead → qualify → deal, disqualify, CSV import + dedup, and a deal
 * stage move to won. Each test owns its fixtures (unique ids per run) so the
 * suite is re-runnable against the migrated test DB.
 */
describe("crm journeys integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let userId: string;
  let brandId: string;
  let pipelineId: string;
  let newStageId: string;
  let qualifiedStageId: string;
  let wonStageId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    userId = newId("usr");
    brandId = newId("br");
    pipelineId = newId("pip");
    newStageId = newId("stg");
    qualifiedStageId = newId("stg");
    wonStageId = newId("stg");
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: "Journey Test Owner",
      role: "admin",
    });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Journey Brand" });
    await db.insert(schema.pipelines).values({
      id: pipelineId,
      brandId,
      slug: pipelineId,
      name: "Journey Pipeline",
    });
    await db.insert(schema.pipelineStages).values([
      { id: newStageId, pipelineId, name: "New", slug: `new-${pipelineId}`, position: 0 },
      {
        id: qualifiedStageId,
        pipelineId,
        name: "Qualified",
        slug: `qualified-${pipelineId}`,
        position: 1,
        pulseHandoffTrigger: true,
      },
      {
        id: wonStageId,
        pipelineId,
        name: "Won",
        slug: `won-${pipelineId}`,
        position: 2,
        isWon: true,
      },
    ]);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("(a) inbound lead lands in the new bucket with an SLA task and no deal", async () => {
    const { createInboundLead } = await import("@/modules/leads/service");
    const { eq } = await import("drizzle-orm");
    // Website payload shape (name/email/phone/company/message), unique per run.
    const websiteLead = {
      firstName: "Nadia",
      lastName: "Haddad",
      email: `nadia-${newId("x")}@example.com`,
      // Unique per run: dedup is by email OR phone, so a fixed phone would
      // merge into the previous run's contact and read as a repeat inbound.
      phone: `+9715${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
      companyName: "Desert Labs",
      brandId,
      source: "website" as const,
      sourceDetail: "contact-form",
      message: "We want to automate our support inbox.",
    };
    const cap = await db.transaction((tx) => createInboundLead(tx, websiteLead));
    expect(cap.createdLead).toBe(true);

    const lead = (await db.select().from(schema.leads).where(eq(schema.leads.id, cap.leadId)))[0]!;
    expect(lead.status).toBe("new");
    expect(lead.qualifiedDealId).toBeNull();

    // No deal exists for the inbound contact — a lead is not a deal.
    const dealsForContact = await db
      .select()
      .from(schema.deals)
      .where(eq(schema.deals.contactId, cap.contactId));
    expect(dealsForContact).toHaveLength(0);

    // A first_response SLA task is attached to the contact, with dealId null.
    const tasks = await db
      .select()
      .from(schema.tasks)
      .where(eq(schema.tasks.contactId, cap.contactId));
    const sla = tasks.find((t) => t.slaKind === "first_response");
    expect(sla).toBeDefined();
    expect(sla!.dealId).toBeNull();
  });

  it("(b) qualify creates a deal, links it both ways, and is idempotent", async () => {
    const { createInboundLead, qualifyLead, advanceLeadStatus } = await import(
      "@/modules/leads/service"
    );
    const { getLeadByQualifiedDeal } = await import("@/modules/leads/repository");
    const { eq } = await import("drizzle-orm");

    const cap = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Omar",
        lastName: "Saleh",
        email: `omar-${newId("x")}@example.com`,
        companyName: "Gulf Retail",
        brandId,
        source: "website",
        message: "Need a CRM audit.",
      }),
    );

    // Convert only from discovery — walk the lead through the stages.
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId: cap.leadId, to: "contacted", actorUserId: userId }),
    );
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId: cap.leadId, to: "discovery_completed", actorUserId: userId }),
    );

    const dealId = await db.transaction((tx) =>
      qualifyLead(tx, {
        leadId: cap.leadId,
        deal: {
          title: "Gulf Retail — CRM audit",
          pipelineId,
          contactId: cap.contactId,
          currency: "USD",
          ownerId: userId,
        },
        actorUserId: userId,
      }),
    );

    const lead = (await db.select().from(schema.leads).where(eq(schema.leads.id, cap.leadId)))[0]!;
    expect(lead.status).toBe("converted");
    expect(lead.qualifiedDealId).toBe(dealId);

    const deal = (await db.select().from(schema.deals).where(eq(schema.deals.id, dealId)))[0]!;
    expect(deal.contactId).toBe(cap.contactId);
    expect(deal.pipelineId).toBe(pipelineId);
    expect(deal.status).toBe("open");

    // Reverse link resolves back to the originating lead.
    const back = await getLeadByQualifiedDeal(db, dealId);
    expect(back?.id).toBe(cap.leadId);

    // Idempotent: a second qualify returns the same deal, creates no new one.
    const dealIdAgain = await db.transaction((tx) =>
      qualifyLead(tx, {
        leadId: cap.leadId,
        deal: { title: "dup", pipelineId, contactId: cap.contactId, currency: "USD" },
        actorUserId: userId,
      }),
    );
    expect(dealIdAgain).toBe(dealId);
    const dealsForContact = await db
      .select()
      .from(schema.deals)
      .where(eq(schema.deals.contactId, cap.contactId));
    expect(dealsForContact).toHaveLength(1);
  });

  it("(c) disqualify moves a new lead to disqualified with the reason", async () => {
    const { createInboundLead, disqualifyLead } = await import("@/modules/leads/service");
    const { eq } = await import("drizzle-orm");

    const cap = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Junk",
        email: `junk-${newId("x")}@example.com`,
        brandId,
        source: "website",
      }),
    );
    await db.transaction((tx) =>
      disqualifyLead(tx, { leadId: cap.leadId, reason: "spam submission", actorUserId: userId }),
    );

    const lead = (await db.select().from(schema.leads).where(eq(schema.leads.id, cap.leadId)))[0]!;
    expect(lead.status).toBe("disqualified");
    expect(lead.disqualifiedReason).toBe("spam submission");
  });

  it("(d) CSV import creates 3 contacts, then re-import merges them (dedup)", async () => {
    const { parseCsv, guessMapping, previewImport, commitImport } = await import(
      "@/modules/capture/csv"
    );
    const { eq, inArray, or } = await import("drizzle-orm");

    const csv =
      "First name,Last name,Email,Phone,Company,Notes\n" +
      "Amina,Yusuf,amina@brightloop.ae,+971 50 123 4567,BrightLoop,note\n" +
      "Karim,Benali,karim@nova.com,,Nova,note\n" +
      "Sophie,Martin,,+971 55 987 6543,Martin & Co,note";

    // Deterministic starting point: these fixed identities may linger from a
    // prior run of this test, so clear them before asserting created === 3.
    await db
      .delete(schema.contacts)
      .where(
        or(
          inArray(schema.contacts.normalizedEmail, ["amina@brightloop.ae", "karim@nova.com"]),
          eq(schema.contacts.normalizedPhone, "+971559876543"),
        ),
      );

    const rows = parseCsv(csv);
    expect(rows).toHaveLength(4); // header + 3 data rows
    const header = rows[0]!;
    const dataRows = rows.slice(1);
    const mapping = guessMapping(header);
    expect(mapping).toEqual([
      "firstName",
      "lastName",
      "email",
      "phone",
      "companyName",
      "notes",
    ]);

    const preview = await previewImport(db, dataRows, mapping);
    expect(preview).toHaveLength(3);
    expect(preview.every((p) => p.problem === null)).toBe(true);
    expect(preview.every((p) => p.willMergeWith === null)).toBe(true);

    const first = await db.transaction((tx) => commitImport(tx, dataRows, mapping, userId));
    expect(first).toMatchObject({ created: 3, merged: 0, skipped: 0 });
    expect(first.skippedDuplicates).toHaveLength(0);

    // Re-import the same rows → F-3: all three are REJECTED as duplicates (same
    // email / mobile), none created, none merged, and each is reported with the
    // existing record it matched. (This is the deliberate override of the old
    // fill-blanks merge — a re-import must not silently duplicate.)
    const second = await db.transaction((tx) => commitImport(tx, dataRows, mapping, userId));
    expect(second).toMatchObject({ created: 0, merged: 0, skipped: 3 });
    expect(second.skippedDuplicates).toHaveLength(3);
    expect(second.skippedDuplicates.every((d) => d.matchedId)).toBe(true);

    // The three contacts really exist exactly once each.
    const amina = await db
      .select()
      .from(schema.contacts)
      .where(eq(schema.contacts.normalizedEmail, "amina@brightloop.ae"));
    expect(amina).toHaveLength(1);
    const sophie = await db
      .select()
      .from(schema.contacts)
      .where(eq(schema.contacts.normalizedPhone, "+971559876543"));
    expect(sophie).toHaveLength(1);
  });

  it("(e) moving a deal into a won stage stays commercial state only", async () => {
    const { createDeal, moveDealStage, getDeal, updateDeal } = await import("@/modules/deals/service");
    const { createOrMergeContact } = await import("@/modules/contacts/service");

    const { contactId } = await db.transaction((tx) =>
      createOrMergeContact(tx, {
        firstName: "Layla",
        lastName: "Nasser",
        email: `layla-${newId("x")}@example.com`,
        preferredLanguage: "en",
        source: "outbound",
      }),
    );
    await expect(
      db.transaction((tx) =>
        createDeal(
          tx,
          {
            title: "Invalid direct win",
            pipelineId,
            stageId: wonStageId,
            contactId,
            currency: "USD",
          },
          { actorUserId: userId },
        ),
      ),
    ).rejects.toThrow(
      "Create the opportunity in an active stage, set its agreed start date, then mark it won",
    );
    const dealId = await db.transaction((tx) =>
      createDeal(
        tx,
        { title: "Won journey deal", pipelineId, contactId, currency: "USD" },
        { actorUserId: userId },
      ),
    );

    const created = (await getDeal(db, dealId))!;
    expect(created.stageId).toBe(newStageId); // defaulted to the first stage
    expect(created.status).toBe("open");

    const blocked = await db.transaction((tx) =>
      moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: userId }),
    );
    expect(blocked).toEqual({
      ok: false,
      error: "Pulse qualification has not completed. Open the Job queue to retry the failed handoff before marking the opportunity won",
    });

    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: "Won Journey Company" });
    await db.transaction((tx) =>
      updateDeal(
        tx,
        dealId,
        { companyId, ownerId: userId },
        userId,
      ),
    );
    expect(
      await db.transaction((tx) =>
        moveDealStage(tx, { dealId, toStageId: qualifiedStageId, actorUserId: userId }),
      ),
    ).toEqual({ ok: true });
    await db
      .update(schema.deals)
      .set({
        pulseCompanyId: newId("pulse_company"),
        pulseDiscoveryChannelId: newId("pulse_workstream"),
        pulseQualifiedAt: new Date(),
      })
      .where((await import("drizzle-orm")).eq(schema.deals.id, dealId));
    await db.transaction((tx) =>
      updateDeal(tx, dealId, { agreedStartAt: "2026-09-01T08:00:00.000Z" }, userId),
    );
    const move = await db.transaction((tx) =>
      moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: userId }),
    );
    expect(move).toEqual({ ok: true });

    const won = (await getDeal(db, dealId))!;
    expect(won.stageId).toBe(wonStageId);
    expect(won.status).toBe("won");
    expect(won.wonAt).not.toBeNull();

    // Play 18: the win reaches Pulse as `opportunity.signed`, once, with the
    // agreed start date on it — and never under the retired job kind or key.
    const { asc, like } = await import("drizzle-orm");
    const wonJobs = () =>
      db
        .select()
        .from(schema.jobOutbox)
        .where(like(schema.jobOutbox.idempotencyKey, `pulse-won:${dealId}:%`))
        .orderBy(asc(schema.jobOutbox.createdAt));
    const [signed, ...more] = await wonJobs();
    expect(more).toHaveLength(0);
    expect(signed!.kind).toBe("pulse.opportunity_won");
    expect(signed!.payload).toMatchObject({
      eventType: "opportunity.signed",
      version: 1,
      data: {
        fennecCompanyId: companyId,
        fennecOpportunityId: dealId,
        signedAt: won.wonAt!.toISOString(),
        // 09:00 business time on the day (Asia/Dubai here), so Pulse's UTC-day
        // reading lands on the day that was agreed.
        agreedStartAt: "2026-09-01T05:00:00.000Z",
        opportunityUrl: expect.stringMatching(new RegExp(`/deals/${dealId}$`)),
      },
    });
    expect(
      await db.select().from(schema.jobOutbox).where(like(schema.jobOutbox.idempotencyKey, `pulse-signed%:${dealId}%`)),
    ).toHaveLength(0);

    // Winning it again is refused by the state machine, and emits nothing.
    expect(
      (await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: userId }))).ok,
    ).toBe(false);
    expect(await wonJobs()).toHaveLength(1);

    // A corrected start date on a won deal reaches the team that staffs it,
    // under the same signature time so Pulse applies it rather than ignoring it.
    await db.transaction((tx) =>
      updateDeal(tx, dealId, { agreedStartAt: "2026-09-15T08:00:00.000Z" }, userId),
    );
    const corrected = await wonJobs();
    expect(corrected).toHaveLength(2);
    expect(corrected[1]!.payload).toMatchObject({
      data: { signedAt: won.wonAt!.toISOString(), agreedStartAt: "2026-09-15T05:00:00.000Z" },
    });
    // Saving the same date again is not a correction.
    await db.transaction((tx) =>
      updateDeal(tx, dealId, { agreedStartAt: "2026-09-15T08:00:00.000Z", title: "Won journey deal (renamed)" }, userId),
    );
    expect(await wonJobs()).toHaveLength(2);
  });

  it("(f) qualification requires company and owner and enqueues the versioned Pulse event", async () => {
    const { createDeal, moveDealStage, updateDeal } = await import("@/modules/deals/service");
    const { createOrMergeContact } = await import("@/modules/contacts/service");
    const { eq } = await import("drizzle-orm");

    const { contactId } = await db.transaction((tx) =>
      createOrMergeContact(tx, {
        firstName: "Pulse",
        lastName: "Prospect",
        email: `pulse-${newId("x")}@example.com`,
        preferredLanguage: "en",
        source: "outbound",
      }),
    );
    const dealId = await db.transaction((tx) =>
      createDeal(
        tx,
        { title: "Pulse qualification", pipelineId, contactId, currency: "USD" },
        { actorUserId: userId },
      ),
    );

    expect(
      await db.transaction((tx) =>
        moveDealStage(tx, { dealId, toStageId: qualifiedStageId, actorUserId: userId }),
      ),
    ).toEqual({ ok: false, error: "Select a company before entering the Pulse handoff stage" });

    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: "Pulse Prospect Ltd" });
    await db.transaction((tx) => updateDeal(tx, dealId, { companyId }, userId));
    expect(
      await db.transaction((tx) =>
        moveDealStage(tx, { dealId, toStageId: qualifiedStageId, actorUserId: userId }),
      ),
    ).toEqual({ ok: false, error: "Assign an owner before entering the Pulse handoff stage" });

    await db.transaction((tx) => updateDeal(tx, dealId, { ownerId: userId }, userId));
    expect(
      await db.transaction((tx) =>
        moveDealStage(tx, { dealId, toStageId: qualifiedStageId, actorUserId: userId }),
      ),
    ).toEqual({ ok: true });

    const [job] = await db
      .select()
      .from(schema.jobOutbox)
      .where(eq(schema.jobOutbox.idempotencyKey, `pulse-qualified:${dealId}`));
    expect(job?.kind).toBe("pulse.opportunity_qualified");
    expect(job?.payload).toMatchObject({
      eventType: "opportunity.qualified",
      version: 1,
      data: {
        fennecCompanyId: companyId,
        companyName: "Pulse Prospect Ltd",
        fennecOpportunityId: dealId,
        owner: { fennecUserId: userId },
      },
    });
    await expect((await import("@/modules/deals/service")).getDeal(db, dealId)).resolves.toMatchObject({
      pulseFennecCompanyId: companyId,
    });

    const replacementCompanyId = newId("cmp");
    await db.insert(schema.companies).values({ id: replacementCompanyId, name: "Other Company" });
    await expect(
      db.transaction((tx) => updateDeal(tx, dealId, { companyId: replacementCompanyId }, userId)),
    ).rejects.toThrow("The company cannot change after Pulse qualification has been queued");
  });

  it("(g) Pulse pipeline configuration is admin-gated through the real MCP runtime", async () => {
    const { buildWriteLayer } = await import("@/mcp/runtime");
    expect(() =>
      buildWriteLayer({ userId, role: "member" }).setPulseHandoffStage({
        pipelineId,
        stageId: qualifiedStageId,
      }),
    ).toThrow("Managers only");
    await expect(
      buildWriteLayer({ userId, role: "admin" }).setPulseHandoffStage({
        pipelineId,
        stageId: qualifiedStageId,
      }),
    ).resolves.toEqual({ ok: true });
  });
});
