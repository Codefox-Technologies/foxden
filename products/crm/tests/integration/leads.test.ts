import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

describe("leads integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let userId: string;
  let brandId: string;
  let pipelineId: string;
  let stageId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    userId = newId("usr");
    brandId = newId("br");
    pipelineId = newId("pip");
    stageId = newId("stg");
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: "Lead Test Owner",
      role: "admin",
    });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Test Brand" });
    await db.insert(schema.pipelines).values({
      id: pipelineId,
      brandId,
      slug: pipelineId,
      name: "Test Pipeline",
    });
    await db.insert(schema.pipelineStages).values({
      id: stageId,
      pipelineId,
      name: "New",
      slug: "new",
      position: 0,
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("captures an inbound lead without a deal, then qualifies it into one", async () => {
    const { createInboundLead, qualifyLead, disqualifyLead, advanceLeadStatus } = await import(
      "@/modules/leads/service"
    );
    const { eq } = await import("drizzle-orm");
    const email = `lead-${newId("x")}@example.com`;

    // Capture: creates a lead + contact + SLA task, but NO deal.
    const cap = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Ada",
        lastName: "Lovelace",
        email,
        companyName: "Analytical Engines",
        brandId,
        source: "website",
        sourceDetail: "contact-form",
        message: "We need an audit",
      }),
    );
    expect(cap.createdLead).toBe(true);

    const lead = (await db.select().from(schema.leads).where(eq(schema.leads.id, cap.leadId)))[0]!;
    expect(lead.status).toBe("new");
    expect(lead.qualifiedDealId).toBeNull();

    const dealsBefore = await db
      .select()
      .from(schema.deals)
      .where(eq(schema.deals.contactId, cap.contactId));
    expect(dealsBefore.length).toBe(0);

    const tasks = await db
      .select()
      .from(schema.tasks)
      .where(eq(schema.tasks.contactId, cap.contactId));
    expect(tasks.some((t) => t.slaKind === "first_response" && t.dealId === null)).toBe(true);

    // Repeat inbound from the same person → no duplicate lead.
    const cap2 = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Ada",
        email,
        brandId,
        source: "website",
        message: "Following up",
      }),
    );
    expect(cap2.createdLead).toBe(false);
    expect(cap2.leadId).toBe(cap.leadId);

    // Convert is gated to the discovery stage — advance the lead there first.
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId: cap.leadId, to: "contacted", actorUserId: userId }),
    );
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId: cap.leadId, to: "discovery_completed", actorUserId: userId }),
    );

    // Convert → creates a deal and flips the lead to converted.
    const dealId = await db.transaction((tx) =>
      qualifyLead(tx, {
        leadId: cap.leadId,
        deal: {
          title: "Analytical Engines — audit",
          pipelineId,
          contactId: cap.contactId,
          currency: "USD",
        },
        actorUserId: userId,
      }),
    );
    const qlead = (await db.select().from(schema.leads).where(eq(schema.leads.id, cap.leadId)))[0]!;
    expect(qlead.status).toBe("converted");
    expect(qlead.qualifiedDealId).toBe(dealId);

    const deal = (await db.select().from(schema.deals).where(eq(schema.deals.id, dealId)))[0]!;
    expect(deal.contactId).toBe(cap.contactId);
    expect(deal.pipelineId).toBe(pipelineId);

    // Qualify is idempotent.
    const dealIdAgain = await db.transaction((tx) =>
      qualifyLead(tx, {
        leadId: cap.leadId,
        deal: { title: "dup", pipelineId, contactId: cap.contactId, currency: "USD" },
        actorUserId: userId,
      }),
    );
    expect(dealIdAgain).toBe(dealId);

    // A qualified lead cannot be disqualified.
    await expect(
      db.transaction((tx) =>
        disqualifyLead(tx, { leadId: cap.leadId, reason: "n/a", actorUserId: userId }),
      ),
    ).rejects.toThrow();
  });

  it("converts with a chosen company: creates/links it to the Opportunity and the contact", async () => {
    const { createInboundLead, qualifyLead, advanceLeadStatus } = await import(
      "@/modules/leads/service"
    );
    const { eq } = await import("drizzle-orm");

    // Capture a lead with NO company — the contact starts unlinked.
    const cap = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Grace",
        email: `grace-${newId("x")}@example.com`,
        brandId,
        source: "website",
      }),
    );
    const contactBefore = (
      await db.select().from(schema.contacts).where(eq(schema.contacts.id, cap.contactId))
    )[0]!;
    expect(contactBefore.companyId).toBeNull();

    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId: cap.leadId, to: "contacted", actorUserId: userId }),
    );
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId: cap.leadId, to: "discovery_completed", actorUserId: userId }),
    );

    // Convert with a brand-new company name ("select or create").
    const companyName = `Hopper Systems ${newId("x")}`;
    const dealId = await db.transaction((tx) =>
      qualifyLead(tx, {
        leadId: cap.leadId,
        deal: { title: "Hopper — audit", pipelineId, contactId: cap.contactId, currency: "USD" },
        companyName,
        actorUserId: userId,
      }),
    );

    const deal = (await db.select().from(schema.deals).where(eq(schema.deals.id, dealId)))[0]!;
    expect(deal.companyId).not.toBeNull();

    // The company exists and both the deal and the lead's contact point at it.
    const company = (
      await db.select().from(schema.companies).where(eq(schema.companies.id, deal.companyId!))
    )[0]!;
    expect(company.name).toBe(companyName);
    const contactAfter = (
      await db.select().from(schema.contacts).where(eq(schema.contacts.id, cap.contactId))
    )[0]!;
    expect(contactAfter.companyId).toBe(deal.companyId);
  });

  it("(bulk) disqualifies working leads in one transaction, skipping a converted one", async () => {
    const { createInboundLead, disqualifyLead, advanceLeadStatus, qualifyLead } = await import(
      "@/modules/leads/service"
    );
    const { inArray } = await import("drizzle-orm");

    const mk = (tag: string) =>
      db.transaction((tx) =>
        createInboundLead(tx, {
          firstName: tag,
          email: `${tag}-${newId("x")}@example.com`,
          brandId,
          source: "website",
        }),
      );
    const a = await mk("bulka");
    const b = await mk("bulkb");
    const c = await mk("bulkc");

    // Convert c so it's terminal — it must be skipped, not abort the batch.
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId: c.leadId, to: "contacted", actorUserId: userId }),
    );
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId: c.leadId, to: "discovery_completed", actorUserId: userId }),
    );
    await db.transaction((tx) =>
      qualifyLead(tx, {
        leadId: c.leadId,
        deal: { title: "bulk-c", pipelineId, contactId: c.contactId, currency: "USD" },
        actorUserId: userId,
      }),
    );

    // The action's batch: c is between a and b, so a converted lead mid-batch must
    // not abort the transaction (its guard throws in JS before any failing SQL).
    await db.transaction(async (tx) => {
      for (const leadId of [a.leadId, c.leadId, b.leadId]) {
        try {
          await disqualifyLead(tx, { leadId, reasonCode: "spam", actorUserId: userId });
        } catch {
          // converted / vanished — skip, keep the batch going.
        }
      }
    });

    const rows = await db
      .select()
      .from(schema.leads)
      .where(inArray(schema.leads.id, [a.leadId, b.leadId, c.leadId]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(a.leadId)!.status).toBe("disqualified");
    expect(byId.get(a.leadId)!.disqualifiedReasonCode).toBe("spam");
    expect(byId.get(b.leadId)!.status).toBe("disqualified");
    expect(byId.get(c.leadId)!.status).toBe("converted"); // untouched
  });

  it("disqualifies a new lead with a reason", async () => {
    const { createInboundLead, disqualifyLead } = await import("@/modules/leads/service");
    const { eq } = await import("drizzle-orm");

    const cap = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Spam",
        email: `spam-${newId("x")}@example.com`,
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

  it("assigns the new lead to ownerId when given (manual/CSV), stays unassigned otherwise (webhook)", async () => {
    const { createInboundLead } = await import("@/modules/leads/service");
    const { eq } = await import("drizzle-orm");

    // Manual/CSV/MCP path: the acting rep owns the lead they add.
    const owned = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Owned",
        email: `owned-${newId("x")}@example.com`,
        brandId,
        source: "manual",
        ownerId: userId,
      }),
    );
    // Webhook path: no ownerId → stays in the shared inbox (unassigned).
    const inbox = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Inbox",
        email: `inbox-${newId("x")}@example.com`,
        brandId,
        source: "website",
      }),
    );

    const ownedLead = (
      await db.select().from(schema.leads).where(eq(schema.leads.id, owned.leadId))
    )[0]!;
    const inboxLead = (
      await db.select().from(schema.leads).where(eq(schema.leads.id, inbox.leadId))
    )[0]!;
    expect(ownedLead.ownerId).toBe(userId);
    expect(inboxLead.ownerId).toBeNull();
  });

  it("skipFold creates a fresh lead instead of folding (CSV re-import wins)", async () => {
    const { createInboundLead } = await import("@/modules/leads/service");
    const email = `refold-${newId("x")}@example.com`;

    const first = await db.transaction((tx) =>
      createInboundLead(tx, { firstName: "Rei", email, brandId, source: "website" }),
    );
    expect(first.createdLead).toBe(true);

    // Default (webhook): a repeat folds into the open lead — no new lead.
    const folded = await db.transaction((tx) =>
      createInboundLead(tx, { firstName: "Rei", email, brandId, source: "website" }),
    );
    expect(folded.createdLead).toBe(false);
    expect(folded.leadId).toBe(first.leadId);

    // Import (skipFold): a fresh, owned lead even though an open one exists.
    const fresh = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Rei",
        email,
        brandId,
        source: "import",
        skipFold: true,
        ownerId: userId,
      }),
    );
    expect(fresh.createdLead).toBe(true);
    expect(fresh.leadId).not.toBe(first.leadId);
  });

  it("keepExistingLead: a nightly outbound reveal of the same person opens one lead, ever", async () => {
    const { createInboundLead, disqualifyLead } = await import("@/modules/leads/service");
    const { eq } = await import("drizzle-orm");
    const email = `sdr-${newId("x")}@example.com`;
    // What Lusha prospecting passes (`createLeadFromLusha`), night after night.
    const reveal = () =>
      db.transaction((tx) =>
        createInboundLead(tx, {
          firstName: "Liz",
          email,
          brandId,
          source: "outbound",
          sourceDetail: "lusha-prospecting",
          ownerId: userId,
          keepExistingLead: true,
          createSlaTask: false,
        }),
      );

    const night1 = await reveal();
    expect(night1.createdLead).toBe(true);
    const night2 = await reveal();
    expect(night2.createdLead).toBe(false);
    expect(night2.leadId).toBe(night1.leadId);

    // A person somebody disqualified stays disqualified: no fresh lead behind their back.
    await db.transaction((tx) => disqualifyLead(tx, { leadId: night1.leadId, reason: "Not a fit", actorUserId: userId }));
    const night3 = await reveal();
    expect(night3.createdLead).toBe(false);
    expect(night3.leadId).toBe(night1.leadId);

    const rows = await db
      .select({ id: schema.leads.id })
      .from(schema.leads)
      .where(eq(schema.leads.contactId, night1.contactId));
    expect(rows).toHaveLength(1);
  });

  it("updateLead persists the lead-qualification fields shown on the lead page", async () => {
    const { createInboundLead, updateLead } = await import("@/modules/leads/service");
    const { eq } = await import("drizzle-orm");

    const cap = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Editable",
        email: `edit-${newId("x")}@example.com`,
        brandId,
        source: "manual",
        leadSource: "referral",
        vertical: "Fintech",
        companySize: "sme",
        ownerId: userId,
      }),
    );

    // The reported bug: editing Company Size must land on the LEAD (its own column
    // is what the detail page reads), and must not disturb the untouched fields.
    await db.transaction((tx) =>
      updateLead(tx, cap.leadId, { companySize: "mid_market" }, userId),
    );
    let lead = (await db.select().from(schema.leads).where(eq(schema.leads.id, cap.leadId)))[0]!;
    expect(lead.companySize).toBe("mid_market");
    expect(lead.leadSource).toBe("referral"); // absent key → unchanged
    expect(lead.vertical).toBe("Fintech");

    // A location-only patch leaves the qualification fields alone; "" clears one.
    await db.transaction((tx) =>
      updateLead(tx, cap.leadId, { location: "UAE", vertical: "" }, userId),
    );
    lead = (await db.select().from(schema.leads).where(eq(schema.leads.id, cap.leadId)))[0]!;
    expect(lead.location).toBe("UAE");
    expect(lead.companySize).toBe("mid_market");
    expect(lead.vertical).toBeNull();
  });

  it("inline field edits route independently — the lead's copy and the contact's copy never cross-contaminate", async () => {
    const { createInboundLead, updateLead } = await import("@/modules/leads/service");
    const { updateContact } = await import("@/modules/contacts/service");
    const { eq } = await import("drizzle-orm");

    const cap = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Diverge",
        email: `div-${newId("x")}@example.com`,
        brandId,
        source: "manual",
        companySize: "sme", // seeds the LEAD's own column only
        ownerId: userId,
      }),
    );
    const leadRow = (await db.select().from(schema.leads).where(eq(schema.leads.id, cap.leadId)))[0]!;
    const contactId = leadRow.contactId;

    // The lead page routes person fields → contact (patchContactFieldAction) and
    // qualification fields → lead (patchLeadFieldAction). Prove the two don't leak
    // into each other and that a single-field patch leaves siblings intact.
    await db.transaction((tx) =>
      updateContact(tx, contactId, { companySize: "enterprise", jobTitle: "CTO" }, userId),
    );
    await db.transaction((tx) => updateLead(tx, cap.leadId, { companySize: "mid_market" }, userId));

    const lead = (await db.select().from(schema.leads).where(eq(schema.leads.id, cap.leadId)))[0]!;
    const contact = (
      await db.select().from(schema.contacts).where(eq(schema.contacts.id, contactId))
    )[0]!;
    expect(lead.companySize).toBe("mid_market"); // lead keeps its own copy
    expect(contact.companySize).toBe("enterprise"); // contact's independent copy
    expect(contact.jobTitle).toBe("CTO"); // sibling contact field patched
    expect(contact.email).toContain("div-"); // untouched field not clobbered
  });

  it("derives last-contacted from outbound touches only, and sorts Never as oldest", async () => {
    const { createInboundLead } = await import("@/modules/leads/service");
    const { listLeads } = await import("@/modules/leads/repository");
    const tag = newId("lc");
    const company = `LastContact ${tag}`;

    const mk = async (first: string, emailKey: string) => {
      const cap = await db.transaction((tx) =>
        createInboundLead(tx, {
          firstName: first,
          lastName: tag,
          email: `${emailKey}-${tag}@example.com`,
          companyName: company,
          brandId,
        }),
      );
      return cap;
    };
    const act = (
      contactId: string,
      kind: (typeof schema.activities.$inferInsert)["kind"],
      occurredAt: string,
      payload?: Record<string, unknown>,
    ) =>
      db.insert(schema.activities).values({
        id: newId("act"),
        kind,
        subjectType: "contact",
        subjectId: contactId,
        contactId,
        actorUserId: userId,
        title: `${kind} touch`,
        occurredAt: new Date(occurredAt),
        payload,
      });

    // A: an outbound call (no-answer still counts) yesterday + a LATER manual
    // note today. last-contacted must be the call, not the note.
    const a = await mk("Recent", "a");
    await act(a.contactId, "call", "2026-08-18T09:00:00Z", { outcome: "no_answer" });
    await act(a.contactId, "note", "2026-08-20T09:00:00Z", { source: "manual" });

    // B: only a synced Gmail message (a note carrying a gmail source) — counts.
    const b = await mk("Gmail", "b");
    await act(b.contactId, "note", "2026-08-15T09:00:00Z", { source: "gmail-sync" });

    // C: only a manual note + a stage change — neither counts → Never.
    const c = await mk("Never", "c");
    await act(c.contactId, "note", "2026-08-20T09:00:00Z", { source: "manual" });
    await act(c.contactId, "stage_changed", "2026-08-20T10:00:00Z", { to: "contacted" });

    const rows = (await listLeads(db, { query: tag, limit: 200 })).rows;
    const byId = new Map(rows.map((r) => [r.lead.id, r.lastContacted]));
    expect(byId.get(a.leadId)).toBe("2026-08-18T09:00:00Z"); // the call, not the later note
    expect(byId.get(b.leadId)).toBe("2026-08-15T09:00:00Z"); // the gmail-sync email
    expect(byId.get(c.leadId)).toBeNull(); // Never

    // Never (coalesced to -infinity) is the most stale in both directions.
    const asc = (await listLeads(db, { query: tag, sort: "lastContacted", dir: "asc", limit: 200 }))
      .rows;
    expect(asc.map((r) => r.lead.id)).toEqual([c.leadId, b.leadId, a.leadId]);
    const desc = (
      await listLeads(db, { query: tag, sort: "lastContacted", dir: "desc", limit: 200 })
    ).rows;
    expect(desc.map((r) => r.lead.id)).toEqual([a.leadId, b.leadId, c.leadId]);
  });

  it("does not report a meeting booked for next month as last-contacted (Bastian, 26 Aug)", async () => {
    const { createInboundLead } = await import("@/modules/leads/service");
    const { listLeads } = await import("@/modules/leads/repository");
    const tag = newId("fut");

    const cap = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Booked",
        lastName: tag,
        email: `booked-${tag}@example.com`,
        companyName: `Future ${tag}`,
        brandId,
      }),
    );

    const act = (kind: (typeof schema.activities.$inferInsert)["kind"], occurredAt: Date, payload?: Record<string, unknown>) =>
      db.insert(schema.activities).values({
        id: newId("act"),
        kind,
        subjectType: "contact",
        subjectId: cap.contactId,
        contactId: cap.contactId,
        actorUserId: userId,
        title: `${kind} touch`,
        occurredAt,
        payload,
      });

    const days = (n: number) => new Date(Date.now() + n * 86_400_000);

    // A real call a week ago, and a discovery call booked for next week. The
    // Google Calendar sync writes the booking as a `meeting` activity dated at
    // the event's START — a genuinely future timestamp, and the right thing to
    // store; it is what puts the meeting on the timeline. `max(occurred_at)`
    // read it as a past touch, so the lead reported "last contacted" on a date
    // that had not happened yet, and sorted as freshly worked in the queue.
    await act("call", days(-7), { outcome: "connected" });
    await act("meeting", days(7), { source: "gcal-sync" });

    const [row] = (await listLeads(db, { query: tag, limit: 200 })).rows;
    expect(row).toBeDefined();
    const lastContacted = new Date(row!.lastContacted!);
    expect(lastContacted.getTime()).toBeLessThanOrEqual(Date.now());
    // Precisely: the call, not the booking.
    expect(Math.round((Date.now() - lastContacted.getTime()) / 86_400_000)).toBe(7);

    // And once the meeting has actually happened it counts, like any other
    // touch — the bound is "not yet", not "never".
    await act("meeting", days(-1), { source: "gcal-sync" });
    const [after] = (await listLeads(db, { query: tag, limit: 200 })).rows;
    expect(Math.round((Date.now() - new Date(after!.lastContacted!).getTime()) / 86_400_000)).toBe(1);
  });

  it("a meeting booked on a DEAL does not reset its idle counter or its warmth", async () => {
    const { recordActivity } = await import("@/modules/activities/service");
    const { runDealHealth } = await import("@/modules/deals/health");
    const { eq } = await import("drizzle-orm");
    const tag = newId("dh");

    const contactId = await db.transaction(async (tx) => {
      const { createOrMergeContact } = await import("@/modules/contacts/service");
      const r = await createOrMergeContact(
        tx,
        { firstName: "Idle", lastName: tag, email: `idle-${tag}@example.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: userId },
      );
      return r.contactId;
    });

    // A deal that has genuinely been idle for 40 days.
    const dealId = newId("dl");
    const fortyDaysAgo = new Date(Date.now() - 40 * 86_400_000);
    await db.insert(schema.deals).values({
      id: dealId,
      pipelineId,
      stageId,
      contactId,
      ownerId: userId,
      title: `Idle deal ${tag}`,
      currency: "USD",
      status: "open",
      createdAt: fortyDaysAgo,
    });

    // Somebody books a kickoff for next month. The Arctic webhook sets `dealId`
    // from the matched open deal and validates `startedAt` as any ISO datetime,
    // so a scheduled meeting reaches this path with a future timestamp.
    await db.transaction((tx) =>
      recordActivity(tx, {
        kind: "meeting",
        subjectType: "deal",
        subjectId: dealId,
        contactId,
        dealId,
        actorUserId: userId,
        title: "Meeting — kickoff",
        occurredAt: new Date(Date.now() + 30 * 86_400_000),
      }),
    );

    // The inline freshness update must not have taken the future timestamp.
    const afterWrite = (await db.select().from(schema.deals).where(eq(schema.deals.id, dealId)))[0]!;
    expect(afterWrite.lastActivityAt).toBeNull();

    // Nor may the nightly job: the deal is still 40 days idle and still cold.
    await db.transaction((tx) => runDealHealth(tx, "2026-08-26"));
    const scored = (await db.select().from(schema.deals).where(eq(schema.deals.id, dealId)))[0]!;
    expect(scored.idleDays).toBeGreaterThanOrEqual(39);
    expect(scored.warmthScore).toBeLessThan(30);

    // Once the meeting has actually happened, both move — the bound is "not
    // yet", not "never".
    await db
      .update(schema.activities)
      .set({ occurredAt: new Date(Date.now() - 3600_000) })
      .where(eq(schema.activities.dealId, dealId));
    await db.transaction((tx) => runDealHealth(tx, "2026-08-26"));
    const fresh = (await db.select().from(schema.deals).where(eq(schema.deals.id, dealId)))[0]!;
    expect(fresh.idleDays).toBe(0);
    expect(fresh.warmthScore).toBeGreaterThan(60);
    // Today's formula by default (N2): round(70·e^0 + 30·min(1/6, 1)) = 75.
    expect(fresh.warmthScore).toBe(75);

    // How the warmth is made is the team's (`deal_warmth_score`, B2): 50 + 50 for one touch.
    const { setSetting } = await import("@/modules/settings/registry");
    const rollback = new Error("rollback");
    let reweighed: number | undefined;
    await db
      .transaction(async (tx) => {
        await setSetting(tx, "deal_warmth_score", "50, 7, 50, 1", userId);
        await runDealHealth(tx, "2026-08-26");
        reweighed = (await tx.select().from(schema.deals).where(eq(schema.deals.id, dealId)))[0]!.warmthScore;
        throw rollback;
      })
      .catch((err) => {
        if (err !== rollback) throw err;
      });
    expect(reweighed).toBe(100);
  });

  it("stamps discovery_completed_at once on first entry, and Meetings Sat counts each lead once", async () => {
    const { createInboundLead, advanceLeadStatus, assignLead } = await import(
      "@/modules/leads/service"
    );
    const { topOfFunnel } = await import("@/modules/reporting/service");
    const { eq } = await import("drizzle-orm");
    const owner = newId("usr");
    await db.insert(schema.users).values({
      id: owner,
      email: `${owner}@test.local`,
      name: "F4 Owner",
      role: "member",
    });
    const tag = newId("f4");
    const from = new Date("2026-07-01T00:00:00Z");
    const to = new Date("2026-08-01T00:00:00Z");

    const mk = async (first: string) => {
      const cap = await db.transaction((tx) =>
        createInboundLead(tx, {
          firstName: first,
          lastName: tag,
          email: `${first}-${tag}@example.com`,
          companyName: `F4 ${tag}`,
          brandId,
        }),
      );
      await db.transaction((tx) =>
        assignLead(tx, { leadId: cap.leadId, ownerId: owner, actorUserId: owner }),
      );
      return cap.leadId;
    };
    const complete = (leadId: string, at: string) =>
      db.transaction((tx) =>
        advanceLeadStatus(tx, { leadId, to: "discovery_completed", actorUserId: owner }, new Date(at)),
      );
    const bookAgain = (leadId: string, at: string) =>
      db.transaction((tx) =>
        advanceLeadStatus(tx, { leadId, to: "discovery_booked", actorUserId: owner }, new Date(at)),
      );

    // X: completed inside the window → counts.
    const x = await mk("Xavier");
    await complete(x, "2026-07-15T00:00:00Z");
    // Y: completed before the window → does not count.
    const y = await mk("Yara");
    await complete(y, "2026-06-15T00:00:00Z");
    // Z: completed BEFORE the window, bounced back to booked, completed AGAIN
    // inside the window. First-entry stamp must survive → does not count.
    const z = await mk("Zed");
    await complete(z, "2026-06-20T00:00:00Z");
    await bookAgain(z, "2026-07-10T00:00:00Z");
    await complete(z, "2026-07-20T00:00:00Z");

    const zRow = (await db.select().from(schema.leads).where(eq(schema.leads.id, z)))[0]!;
    expect(zRow.discoveryCompletedAt?.toISOString()).toBe("2026-06-20T00:00:00.000Z"); // not re-stamped

    // Meetings Sat is the Overview's count: the leads that reached
    // Discovery sat in the window, once each, dated by the move, which the
    // audit stamps at the real time. So July holds none of them, and the hour
    // around now holds all three, Z once although it sat twice.
    const sat = async (window: { from: Date; to: Date }) =>
      (await topOfFunnel(db, { ...window, ownerId: owner })).stages.find((s) => s.key === "meetingsSat")!.count;
    expect(await sat({ from, to })).toBe(0);
    expect(await sat({ from: new Date(Date.now() - 3_600_000), to: new Date(Date.now() + 60_000) })).toBe(3);
  });

  it("the inbound-lead push deep-links to the lead, not the list", async () => {
    // Both pushes name a person; landing on /leads made the team find that
    // person by hand in a list that may already hold hundreds of rows.
    const { createInboundLead } = await import("@/modules/leads/service");
    const { and, eq, sql: dsql } = await import("drizzle-orm");
    const subId = newId("psh");
    await db.insert(schema.pushSubscriptions).values({
      id: subId,
      userId,
      endpoint: `https://push.test/${subId}`,
      p256dh: "test-p256dh",
      auth: "test-auth",
    });

    const email = `push-${newId("x")}@example.com`;
    const cap = await db.transaction((tx) =>
      createInboundLead(tx, { firstName: "Grace", email, brandId, source: "website" }),
    );
    // A repeat message folds onto the open lead, so its push links there too.
    const repeat = await db.transaction((tx) =>
      createInboundLead(tx, { firstName: "Grace", email, brandId, source: "website" }),
    );
    expect(repeat.leadId).toBe(cap.leadId);

    const jobs = await db
      .select({ url: dsql<string>`${schema.jobOutbox.payload}->'payload'->>'url'` })
      .from(schema.jobOutbox)
      .where(
        and(
          eq(schema.jobOutbox.kind, "push.send"),
          dsql`${schema.jobOutbox.payload}->>'subscriptionId' = ${subId}`,
        ),
      );
    expect(jobs.map((j) => j.url)).toEqual([`/leads/${cap.leadId}`, `/leads/${cap.leadId}`]);
  });
});
