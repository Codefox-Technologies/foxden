import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Locks in the leads read side — the queries the /leads list, the lead detail,
 * the dashboard tile, the contact page and the Reports funnel all depend on:
 * listLeads (filters + true total vs limit), countLeads, getLeadDetail joins,
 * leadsForContact, getLeadByQualifiedDeal, leadsFunnel and leadDecisions. Scoped to its own
 * owner/brand; global counts are asserted as deltas (integration files run
 * serially, so no concurrent writer perturbs them mid-test).
 */
describe("leads read queries integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let userId: string;
  let ownerName: string;
  let brandId: string;
  let pipelineId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    userId = newId("usr");
    ownerName = `Reader ${userId}`;
    brandId = newId("br");
    pipelineId = newId("pip");
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: ownerName,
      role: "admin",
    });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Reader Brand" });
    await db.insert(schema.pipelines).values({
      id: pipelineId,
      brandId,
      slug: pipelineId,
      name: "Reader Pipeline",
    });
    await db.insert(schema.pipelineStages).values({
      id: newId("stg"),
      pipelineId,
      name: "New",
      slug: `new-${pipelineId}`,
      position: 0,
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("lists, counts, joins, and funnels leads correctly", async () => {
    const {
      createInboundLead,
      assignLead,
      advanceLeadStatus,
      qualifyLead,
      disqualifyLead,
    } = await import("@/modules/leads/service");
    const { listLeads, countLeads, getLeadDetail, leadsForContact, getLeadByQualifiedDeal } =
      await import("@/modules/leads/repository");
    const { leadDecisions, leadsFunnel } = await import("@/modules/reporting/service");

    const countBefore = await countLeads(db);
    const newCountBefore = await countLeads(db, "new");
    const funnelBefore = await leadsFunnel(db);
    const startedAt = new Date();
    const decisionsBefore = await leadDecisions(db, 90, startedAt);

    // Four leads on a fresh brand/owner: one per outcome we want to read back.
    const make = (company: string) =>
      db.transaction((tx) =>
        createInboundLead(tx, {
          firstName: company.split(" ")[0]!,
          lastName: "Reader",
          email: `${newId("x")}@example.com`,
          companyName: company,
          brandId,
          source: "website",
        }),
      );
    const l1 = await make("Acme Reads"); // stays new
    const l2 = await make("Beta Reads"); // → contacted → discovery booked
    const l3 = await make("Gamma Reads"); // → converted (deal)
    const l4 = await make("Delta Reads"); // → disqualified (no_budget)

    for (const c of [l1, l2, l3, l4]) {
      await db.transaction((tx) => assignLead(tx, { leadId: c.leadId, ownerId: userId, actorUserId: userId }));
    }
    await db.transaction((tx) => advanceLeadStatus(tx, { leadId: l2.leadId, to: "contacted", actorUserId: userId }));
    // One stage further than the others go, so the funnel's stage split has a
    // non-zero bucket that is neither the first stage nor a terminal one.
    await db.transaction((tx) => advanceLeadStatus(tx, { leadId: l2.leadId, to: "discovery_booked", actorUserId: userId }));
    await db.transaction((tx) => advanceLeadStatus(tx, { leadId: l3.leadId, to: "contacted", actorUserId: userId }));
    await db.transaction((tx) => advanceLeadStatus(tx, { leadId: l3.leadId, to: "discovery_completed", actorUserId: userId }));
    const dealId = await db.transaction((tx) =>
      qualifyLead(tx, {
        leadId: l3.leadId,
        deal: { title: "Gamma Reads — audit", pipelineId, contactId: l3.contactId, currency: "USD" },
        actorUserId: userId,
      }),
    );
    await db.transaction((tx) =>
      disqualifyLead(tx, { leadId: l4.leadId, reasonCode: "no_budget", actorUserId: userId }),
    );

    // listLeads scoped to my owner returns exactly my four, newest first.
    const all = await listLeads(db, { ownerId: userId });
    expect(all.total).toBe(4);
    expect(all.rows).toHaveLength(4);
    expect(all.rows[0]!.lead.id).toBe(l4.leadId); // created last → first

    // Status filter narrows.
    expect((await listLeads(db, { ownerId: userId, status: "new" })).total).toBe(1);
    expect((await listLeads(db, { ownerId: userId, status: "converted" })).total).toBe(1);

    // Query filter matches company; the converted row carries its deal title (join).
    const gamma = await listLeads(db, { ownerId: userId, query: "gamma" });
    expect(gamma.total).toBe(1);
    expect(gamma.rows[0]!.dealTitle).toBe("Gamma Reads — audit");
    expect(gamma.rows[0]!.ownerName).toBe(ownerName);

    // limit caps the rows but total stays truthful.
    const capped = await listLeads(db, { ownerId: userId, limit: 2 });
    expect(capped.rows).toHaveLength(2);
    expect(capped.total).toBe(4);

    // offset pages through the same order without skipping or repeating a row —
    // this is what a reader over MCP walks to get past the 200-row cap.
    const page2 = await listLeads(db, { ownerId: userId, limit: 2, offset: 2 });
    expect(page2.rows).toHaveLength(2);
    expect(page2.total).toBe(4);
    const paged = [...capped.rows, ...page2.rows].map((r) => r.lead.id);
    expect(new Set(paged).size).toBe(4);
    expect(paged).toEqual(all.rows.map((r) => r.lead.id));
    // Past the end is an empty page, not the first one again.
    expect((await listLeads(db, { ownerId: userId, limit: 2, offset: 4 })).rows).toHaveLength(0);

    // partnerId narrows to the leads one partner introduced.
    const partnerId = newId("prt");
    await db.insert(schema.partners).values({
      id: partnerId,
      contactId: l1.contactId,
      brandId,
      name: `Reader Partner ${partnerId}`,
    });
    await db
      .update(schema.leads)
      .set({ partnerId })
      .where(eq(schema.leads.id, l2.leadId));
    const byPartner = await listLeads(db, { ownerId: userId, partnerId });
    expect(byPartner.total).toBe(1);
    expect(byPartner.rows[0]!.lead.id).toBe(l2.leadId);

    // countLeads deltas (global, but serial so deltas are exact).
    expect((await countLeads(db)) - countBefore).toBe(4);
    expect((await countLeads(db, "new")) - newCountBefore).toBe(1);

    // getLeadDetail joins owner name + deal title.
    const detail = await getLeadDetail(db, l3.leadId);
    expect(detail?.contactName).toBe("Gamma Reader");
    expect(detail?.ownerName).toBe(ownerName);
    expect(detail?.dealTitle).toBe("Gamma Reads — audit");

    // Provenance both ways.
    const forContact = await leadsForContact(db, l3.contactId);
    expect(forContact.map((r) => r.id)).toContain(l3.leadId);
    expect((await getLeadByQualifiedDeal(db, dealId))?.id).toBe(l3.leadId);

    // Funnel deltas: +1 converted, +1 disqualified, +1 for the no_budget reason.
    const funnelAfter = await leadsFunnel(db);
    expect(funnelAfter.converted - funnelBefore.converted).toBe(1);
    expect(funnelAfter.disqualified - funnelBefore.disqualified).toBe(1);
    const noBudgetBefore =
      funnelBefore.byDisqualifyReason.find((r) => r.reason === "no_budget")?.count ?? 0;
    const noBudgetAfter =
      funnelAfter.byDisqualifyReason.find((r) => r.reason === "no_budget")?.count ?? 0;
    expect(noBudgetAfter - noBudgetBefore).toBe(1);

    // The stage split: l1 sat at new, l2 was walked to discovery booked. Before
    // this existed the card could not tell those two apart — both were "in
    // progress" — which is why moving a lead changed nothing on it.
    const stage = (f: typeof funnelAfter, s: string) =>
      f.byStage.find((x) => x.stage === s)?.count ?? 0;
    expect(stage(funnelAfter, "new") - stage(funnelBefore, "new")).toBe(1);
    expect(stage(funnelAfter, "contacted") - stage(funnelBefore, "contacted")).toBe(0);
    expect(
      stage(funnelAfter, "discovery_booked") - stage(funnelBefore, "discovery_booked"),
    ).toBe(1);
    expect(funnelAfter.byStage.map((x) => x.stage)).toEqual([
      "new",
      "outreach_attempted",
      "contacted",
      "discovery_booked",
      "discovery_completed",
      "nurture",
    ]);

    // The identity the chip row rests on: it must sum to the tile it sits under.
    expect(funnelAfter.byStage.reduce((n, x) => n + x.count, 0)).toBe(funnelAfter.inProgress);
    // And the one the five tiles rest on. Converted counts opportunities,
    // so a second person converted into one is captured and in no tile; that is
    // the only gap, and these four leads, one per tile, leave it as it was.
    const gap = (f: typeof funnelAfter) => f.total - (f.inProgress + f.converted + f.disqualified);
    expect(gap(funnelAfter)).toBe(gap(funnelBefore));

    // A lead CAPTURED before the window and DECIDED inside it. The card is a
    // capture cohort, so it belongs to neither tile — that is the documented
    // behaviour, and it is the exact row shape (a production lead
    // captured 30 July, converted 31 August) that a re-key to the decision
    // timestamps would move. Re-key `disqualified` to `disqualified_at` and the
    // second expectation below reads 3, so the rewrite the docstring warns about
    // cannot land quietly.
    const backdated = await make("Epsilon Reads");
    await sql`UPDATE leads SET created_at = now() - interval '100 days' WHERE id = ${backdated.leadId}`;
    await db.transaction((tx) =>
      disqualifyLead(tx, { leadId: backdated.leadId, reasonCode: "spam", actorUserId: userId }),
    );
    // And one captured a minute more than 90 days ago, which a rolling
    // "now minus 90 days" cutoff left out while the decisions window, opening
    // at business midnight, took it in. Both cards now start at that midnight
    // (Bastian's PRD, section 8 item 13), so the funnel counts it too
    // (bar the day's first minute) and it is not captured earlier. It has no
    // reason code, so it is "unspecified".
    const edge = await make("Zeta Reads");
    await sql`UPDATE leads SET created_at = now() - interval '90 days 1 minute' WHERE id = ${edge.leadId}`;
    await db.transaction((tx) => disqualifyLead(tx, { leadId: edge.leadId, actorUserId: userId }));
    const funnelWithBackdated = await leadsFunnel(db);
    expect(funnelWithBackdated.total - funnelBefore.total).toBe(5);
    expect(funnelWithBackdated.disqualified - funnelBefore.disqualified).toBe(2);
    expect(gap(funnelWithBackdated)).toBe(gap(funnelBefore));

    // The same leads on the decision clock, which is what that report exists
    // for: decided today, so they count, however long ago they arrived. The
    // backdated one is the one the funnel above cannot see, so `capturedEarlier`.
    const reason = (d: typeof decisionsBefore, r: string) =>
      d.byDisqualifyReason.find((x) => x.reason === r)?.count ?? 0;
    const delta = (d: typeof decisionsBefore) => ({
      converted: d.converted - decisionsBefore.converted,
      disqualified: d.disqualified - decisionsBefore.disqualified,
      capturedEarlier: d.capturedEarlier - decisionsBefore.capturedEarlier,
    });
    const decisions = await leadDecisions(db);
    expect(delta(decisions)).toEqual({ converted: 1, disqualified: 3, capturedEarlier: 1 });
    expect(reason(decisions, "no_budget") - reason(decisionsBefore, "no_budget")).toBe(1);
    expect(reason(decisions, "spam") - reason(decisionsBefore, "spam")).toBe(1);
    expect(reason(decisions, "unspecified") - reason(decisionsBefore, "unspecified")).toBe(1);
    // The two cards reconcile: the funnel's decided plus the ones it cannot see.
    expect(
      decisions.converted + decisions.disqualified -
        (decisionsBefore.converted + decisionsBefore.disqualified),
    ).toBe(
      funnelWithBackdated.converted + funnelWithBackdated.disqualified -
        (funnelBefore.converted + funnelBefore.disqualified) +
        (decisions.capturedEarlier - decisionsBefore.capturedEarlier),
    );
    // `now` ends the window as well as dating it: as of when this test started,
    // none of that had been decided yet.
    expect(delta(await leadDecisions(db, 90, startedAt))).toEqual({
      converted: 0,
      disqualified: 0,
      capturedEarlier: 0,
    });

    // The window opens at that business midnight, so a decision just after it
    // counts. A conversion
    // is dated by the decision too, however long ago the lead arrived.
    await sql`UPDATE leads SET disqualified_at = ${decisions.since}::timestamptz + interval '1 minute' WHERE id = ${backdated.leadId}`;
    await sql`UPDATE leads SET created_at = now() - interval '100 days' WHERE id = ${l3.leadId}`;
    expect(delta(await leadDecisions(db))).toEqual({
      converted: 1,
      disqualified: 3,
      capturedEarlier: 2,
    });

    // A decision older than the window is out, whenever the lead was captured.
    await sql`UPDATE leads SET qualified_at = now() - interval '100 days' WHERE id = ${l3.leadId}`;
    await sql`UPDATE leads SET disqualified_at = now() - interval '100 days' WHERE id = ${l4.leadId}`;
    const decisionsAged = await leadDecisions(db);
    expect(delta(decisionsAged)).toEqual({ converted: 0, disqualified: 2, capturedEarlier: 1 });
    expect(reason(decisionsAged, "no_budget") - reason(decisionsBefore, "no_budget")).toBe(0);

    // Only decisions that still stand: a decision stamp left on a lead that is
    // not decided, which is what a reopen path would leave behind, counts
    // nowhere, `capturedEarlier` included.
    await sql`UPDATE leads SET created_at = now() - interval '100 days', qualified_at = now(), disqualified_at = now() WHERE id = ${l1.leadId}`;
    expect(delta(await leadDecisions(db))).toEqual({
      converted: 0,
      disqualified: 2,
      capturedEarlier: 1,
    });
  });
});
