import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { and, eq, like } from "drizzle-orm";
import { newId } from "@/common/ids";

// This file is the instance with no Pulse: the suite's setup names it for
// everybody else, and nothing has read env() yet.
delete process.env.PULSE_HANDOFF_URL;
delete process.env.PULSE_HANDOFF_SECRET;
delete process.env.CODEFOX_APEX;

// For the one page rendered below: an admin's session, and copy that is its
// own key, so a control's label in the markup is the control itself.
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "usr_admin", role: "admin" }) }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
// The page's dialogs (FNC-239) are client components that read their copy
// through next-intl's hook; here, as on the server, a message is its key.
vi.mock("next-intl", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useTranslations: () => (key: string) => key,
}));

/**
 * Play 18, W-5: "With Pulse unconfigured, the win still happens and no job is
 * queued." Without Pulse nothing ever writes a deal's discovery channel, so the
 * two Pulse guards on a win would have refused every win on such an instance.
 */
describe("an instance with no Pulse", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let moveDealStage: typeof import("@/modules/deals/service").moveDealStage;
  let updateDeal: typeof import("@/modules/deals/service").updateDeal;
  let createDeal: typeof import("@/modules/deals/service").createDeal;
  let createKickoffTask: typeof import("@/modules/deals/kickoff").createKickoffTask;
  let proposals: typeof import("@/modules/deals/proposals");
  let qualifyLead: typeof import("@/modules/leads/service").qualifyLead;
  let mergeCompanies: typeof import("@/modules/companies/service").mergeCompanies;

  let ownerId: string;
  let brandId: string;
  let pipelineId: string;
  const stage: Record<string, string> = {};

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ moveDealStage, updateDeal, createDeal } = await import("@/modules/deals/service"));
    ({ createKickoffTask } = await import("@/modules/deals/kickoff"));
    proposals = await import("@/modules/deals/proposals");
    ({ qualifyLead } = await import("@/modules/leads/service"));
    ({ mergeCompanies } = await import("@/modules/companies/service"));
    const { features } = await import("@/config/env");
    expect(features.pulseHandoff()).toBe(false);
    ownerId = newId("usr");
    await db.insert(schema.users).values({ id: ownerId, email: `${ownerId}@codefox.test`, name: "Bastian", role: "member" });
    brandId = newId("br");
    pipelineId = newId("pip");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "No Pulse" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "No Pulse" });
    for (const [slug, name, position, flags] of [
      // First, as the seed makes it: where a converted lead lands.
      ["qualified-opportunity", "Qualified", 0, { pulseHandoffTrigger: true }],
      ["proposal-commercials", "Proposal & Commercials", 1, {}],
      // A won stage made before migration 0197 asks for a company (DEAL-16).
      ["closed-won", "Closed Won", 3, { isWon: true, needsCompany: true }],
    ] as const) {
      stage[slug] = newId("stg");
      await db.insert(schema.pipelineStages).values({ id: stage[slug]!, pipelineId, name, slug, position, ...flags });
    }
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  // Only Pulse's won event needs the agreed start date, so without Pulse the win
  // asks for none, its kickoff reads cleanly without one, and a date set
  // afterwards can be cleared again.
  it("wins a deal with no agreed start date, and queues nothing for a Pulse that is not there — nor for a date set later", async () => {
    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: "Acme" });
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Matthew", source: "outbound" });
    await expect(
      db.transaction((tx) =>
        createDeal(tx, { title: "Acme", pipelineId, stageId: stage["closed-won"]!, contactId }, { actorUserId: ownerId }),
      ),
    ).rejects.toThrow("Create the opportunity in an active stage, then mark it won");
    const dealId = newId("dl");
    await db.insert(schema.deals).values({ id: dealId, pipelineId, stageId: stage["proposal-commercials"]!, contactId, companyId, ownerId, title: "Acme" });

    expect(await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: stage["closed-won"]!, actorUserId: ownerId }))).toEqual({ ok: true });
    await db.transaction((tx) => createKickoffTask(tx, dealId));
    const kickoff = async () =>
      (await db.select().from(schema.tasks).where(and(eq(schema.tasks.dealId, dealId), eq(schema.tasks.slaKind, "kickoff"))))[0]!.title;
    const dateless = /^Kickoff: Acme\. Won \d{1,2} [A-Z][a-z]{2}\.$/;
    expect(await kickoff()).toMatch(dateless);
    await db.transaction((tx) => updateDeal(tx, dealId, { agreedStartAt: "2026-10-08T05:00:00.000Z" }, ownerId));
    expect(await kickoff()).toMatch(/, agreed start \d{1,2} [A-Z][a-z]{2}\.$/);
    await db.transaction((tx) => updateDeal(tx, dealId, { agreedStartAt: null }, ownerId));
    expect(await kickoff()).toMatch(dateless);

    const [row] = await db.select().from(schema.deals).where(eq(schema.deals.id, dealId));
    expect(row).toMatchObject({ status: "won", agreedStartAt: null });
    expect(await db.select().from(schema.jobOutbox).where(like(schema.jobOutbox.idempotencyKey, `pulse-%:${dealId}%`))).toHaveLength(0);
  });

  // What MCP's resolve_stage_proposal sends when it is given no date.
  it("confirms a proposed win with no agreed start date", async () => {
    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: "Acme" });
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Matthew", source: "outbound" });
    const dealId = newId("dl");
    await db.insert(schema.deals).values({ id: dealId, pipelineId, stageId: stage["proposal-commercials"]!, contactId, companyId, ownerId, title: "Acme" });
    const proposalId = await db.transaction((tx) =>
      proposals.proposeStage(tx, { dealId, toStageSlug: "closed-won", ruleId: null, evidence: { signers: ["Matthew Adams"] } }),
    );

    expect(
      await db.transaction((tx) => proposals.resolveProposal(tx, { proposalId: proposalId!, decision: "confirm", actorUserId: ownerId })),
    ).toEqual({ ok: true, dealId, won: true });
  });

  // The deal page's dialog arrives filled with the deal's date. Emptied, it
  // means "none agreed" — it used to keep the old date.
  it("clears the date when the dialog is emptied on purpose", async () => {
    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: "Apex" });
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Willem", source: "outbound" });
    const dealId = newId("dl");
    await db.insert(schema.deals).values({
      id: dealId,
      pipelineId,
      stageId: stage["proposal-commercials"]!,
      contactId,
      companyId,
      ownerId,
      title: "Apex",
      agreedStartAt: new Date("2026-10-08T05:00:00.000Z"),
    });
    const proposalId = await db.transaction((tx) =>
      proposals.proposeStage(tx, { dealId, toStageSlug: "closed-won", ruleId: null, evidence: { signers: ["Willem Steyn"] } }),
    );
    expect(
      await db.transaction((tx) =>
        proposals.resolveProposal(tx, { proposalId: proposalId!, decision: "confirm", agreedStartDate: null, actorUserId: ownerId }),
      ),
    ).toEqual({ ok: true, dealId, won: true });
    const [row] = await db.select().from(schema.deals).where(eq(schema.deals.id, dealId));
    expect(row).toMatchObject({ status: "won", agreedStartAt: null });
  });

  // A deal can skip the handoff stage, and with no Pulse nothing else checked owner or company.
  it("refuses a win with no company, then with no owner", async () => {
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Matthew", source: "outbound" });
    const dealId = newId("dl");
    await db.insert(schema.deals).values({
      id: dealId,
      pipelineId,
      stageId: stage["proposal-commercials"]!,
      contactId,
      ownerId,
      title: "Acme",
      agreedStartAt: new Date("2026-10-01T05:00:00Z"),
    });
    const win = () => db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: stage["closed-won"]!, actorUserId: ownerId }));

    expect(await win()).toEqual({ ok: false, error: "Select a company before marking the opportunity won" });
    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: "Acme" });
    await db.update(schema.deals).set({ companyId, ownerId: null }).where(eq(schema.deals.id, dealId));
    expect(await win()).toEqual({ ok: false, error: "Assign an owner before marking the opportunity won" });
    const [refused] = await db.select().from(schema.deals).where(eq(schema.deals.id, dealId));
    expect(refused).toMatchObject({ status: "open", wonAt: null });

    await db.update(schema.deals).set({ ownerId }).where(eq(schema.deals.id, dealId));
    expect(await win()).toEqual({ ok: true });
    expect(await db.select().from(schema.jobOutbox).where(like(schema.jobOutbox.idempotencyKey, `pulse-%:${dealId}%`))).toHaveLength(0);
  });

  // DEAL-16 (B4): the won stage's "Needs a company to win" off, a person's deal is won without one.
  it("wins without a company where the won stage does not ask for one", async () => {
    const { updateStage } = await import("@/modules/pipelines/service");
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Petra", source: "outbound" });
    const dealId = newId("dl");
    await db.insert(schema.deals).values({ id: dealId, pipelineId, stageId: stage["proposal-commercials"]!, contactId, ownerId, title: "Petra's renovation" });
    await expect(db.transaction((tx) => updateStage(tx, stage["proposal-commercials"]!, { needsCompany: false }, ownerId))).rejects.toThrow("Only a won stage");
    await db.transaction((tx) => updateStage(tx, stage["closed-won"]!, { needsCompany: false }, ownerId));
    try {
      expect(await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: stage["closed-won"]!, actorUserId: ownerId }))).toEqual({ ok: true });
    } finally {
      await db.transaction((tx) => updateStage(tx, stage["closed-won"]!, { needsCompany: true }, ownerId));
    }
  });

  // The edit waits on the win's row lock, so it reads the deal won and refuses,
  // rather than reading it open and clearing the owner once the win commits.
  it("an owner cleared while the win is committing is refused", async () => {
    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: "Acme" });
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Matthew", source: "outbound" });
    const dealId = newId("dl");
    await db.insert(schema.deals).values({
      id: dealId,
      pipelineId,
      stageId: stage["proposal-commercials"]!,
      contactId,
      companyId,
      ownerId,
      title: "Acme",
      agreedStartAt: new Date("2026-10-01T05:00:00Z"),
    });
    let moved!: () => void;
    let commit!: () => void;
    const hasMoved = new Promise<void>((r) => (moved = r));
    const held = new Promise<void>((r) => (commit = r));
    const win = db.transaction(async (tx) => {
      const res = await moveDealStage(tx, { dealId, toStageId: stage["closed-won"]!, actorUserId: ownerId });
      moved();
      await held;
      return res;
    });
    await hasMoved;
    const clear = db.transaction((tx) => updateDeal(tx, dealId, { ownerId: null }, ownerId));
    clear.catch(() => {});
    // Commit only once the edit is queued behind the win's lock.
    while ((await sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).length === 0) {
      await new Promise((r) => setTimeout(r, 20));
    }
    commit();

    expect(await win).toEqual({ ok: true });
    await expect(clear).rejects.toThrow("An owner is required for a won opportunity");
    const [row] = await db.select().from(schema.deals).where(eq(schema.deals.id, dealId));
    expect(row).toMatchObject({ status: "won", ownerId });
  });

  /** A lead at Discovery Completed, its contact at `companyId` when given. */
  const convertibleLead = async (companyId: string | null) => {
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Thandi", source: "website", companyId });
    const leadId = newId("lead");
    await db.insert(schema.leads).values({ id: leadId, contactId, companyId, brandId, ownerId, status: "discovery_completed" });
    return { leadId, contactId };
  };
  const pulseJobs = (dealId: string) =>
    db.select().from(schema.jobOutbox).where(like(schema.jobOutbox.idempotencyKey, `pulse-%:${dealId}%`));

  // The seed marks Qualified as the Pulse handoff stage on every install, and
  // the stage acted on its own: "Select a company before creating an
  // opportunity in the Pulse handoff stage", for a Pulse that is not there.
  it("converts a lead with no company into the handoff stage, moves it back in without one and clears its owner there", async () => {
    const { leadId, contactId } = await convertibleLead(null);
    const dealId = await db.transaction((tx) =>
      qualifyLead(tx, { leadId, deal: { title: "Thandi", pipelineId, contactId, currency: "USD" }, actorUserId: ownerId }),
    );
    const [row] = await db.select().from(schema.deals).where(eq(schema.deals.id, dealId));
    expect(row).toMatchObject({ stageId: stage["qualified-opportunity"], companyId: null, pulseFennecCompanyId: null });

    const move = (to: string) => db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: stage[to]!, actorUserId: ownerId }));
    expect(await move("proposal-commercials")).toEqual({ ok: true });
    expect(await move("qualified-opportunity")).toEqual({ ok: true });
    // Nor does the stage hold a deal to a company and an owner while it sits there.
    await db.transaction((tx) => updateDeal(tx, dealId, { title: "Thandi B", ownerId: null }, ownerId));
    const [edited] = await db.select().from(schema.deals).where(eq(schema.deals.id, dealId));
    expect(edited).toMatchObject({ title: "Thandi B", companyId: null, ownerId: null });
    expect(await pulseJobs(dealId)).toHaveLength(0);
  });

  // Entering the stage stamped the deal with its company, and the stamp's CHECK
  // held the company there for good: "The company cannot change after Pulse
  // qualification has been queued", though nothing was, and a merge refused.
  it("leaves a converted deal's company free to be merged away and changed", async () => {
    const [held, kept, later] = [newId("cmp"), newId("cmp"), newId("cmp")];
    await db.insert(schema.companies).values([
      { id: held, name: "Acme" },
      { id: kept, name: "Acme (Pty) Ltd" },
      { id: later, name: "Acme Holdings" },
    ]);
    const { leadId, contactId } = await convertibleLead(held);
    const dealId = await db.transaction((tx) =>
      qualifyLead(tx, { leadId, deal: { title: "Acme", pipelineId, contactId, currency: "USD" }, actorUserId: ownerId }),
    );
    const deal = async () => (await db.select().from(schema.deals).where(eq(schema.deals.id, dealId)))[0];
    expect(await deal()).toMatchObject({ stageId: stage["qualified-opportunity"], companyId: held, pulseFennecCompanyId: null });

    expect(await db.transaction((tx) => mergeCompanies(tx, { keepId: kept, mergeIds: [held] }, ownerId))).toEqual({ merged: 1 });
    expect(await deal()).toMatchObject({ companyId: kept });
    await db.transaction((tx) => updateDeal(tx, dealId, { companyId: later }, ownerId));
    expect(await deal()).toMatchObject({ companyId: later, pulseFennecCompanyId: null });
    expect(await pulseJobs(dealId)).toHaveLength(0);
  });

  // The seed flags a stage on every install, and here nothing reads the flag
  // and no screen or tool can move it: removing that stage was refused with
  // "Choose another stage for the handoff first", which nobody here could do.
  it("removes a never-used stage that carries the handoff flag", async () => {
    const { removeStage } = await import("@/modules/pipelines/service");
    const id = newId("pip");
    // A slug no automation rule in the suite names, or the rule check refuses it first.
    const flagged = `intro-${id}`;
    await db.insert(schema.pipelines).values({ id, brandId, slug: id, name: "No Pulse, reshaped" });
    await db.insert(schema.pipelineStages).values([
      { id: newId("stg"), pipelineId: id, name: "Intro", slug: flagged, position: 0, pulseHandoffTrigger: true },
      { id: newId("stg"), pipelineId: id, name: "Pitch", slug: "pitch", position: 1 },
      { id: newId("stg"), pipelineId: id, name: "Closed Won", slug: "closed-won", position: 2, isWon: true },
    ]);
    await db.transaction((tx) => removeStage(tx, { pipeline: id, stageSlug: flagged }, ownerId));
    const left = await db
      .select({ slug: schema.pipelineStages.slug })
      .from(schema.pipelineStages)
      .where(eq(schema.pipelineStages.pipelineId, id))
      .orderBy(schema.pipelineStages.position);
    expect(left.map((s) => s.slug)).toEqual(["pitch", "closed-won"]);
  });

  // This pipeline's Qualified carries the flag, as the seeded one does.
  it("shows a manager no Pulse handoff badge or select in Settings → Pipelines", { timeout: 30_000 }, async () => {
    const { default: PipelinesSettingsPage } = await import("@/app/(crm)/settings/pipelines/page");
    const html = renderToStaticMarkup(await PipelinesSettingsPage());
    expect(html).toContain("No Pulse");
    expect(html).not.toContain("pulseHandoffStage");
    // The button that opens the handoff select (FNC-239).
    expect(html).not.toContain("pulseHandoffShort");
  });
});
