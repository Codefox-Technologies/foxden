import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { and, eq, sql as dsql } from "drizzle-orm";
import { db, sql } from "@/db/client";
import * as s from "@/db/schema";
import { newId } from "@/common/ids";
import { LEAD_STAGE_ROLES, STAGE_KEY, ladderOf } from "@/modules/leads/stage-roles";
import { LEAD_STAGES, defaultStageLabel, stageLabel } from "@/modules/leads/stage-labels";
import { changeOptionListItem, leadStages } from "@/modules/settings/option-lists";
import { getSettings, listSettings, setSetting } from "@/modules/settings/registry";
import { boardFields } from "@/modules/boards/service";
import { advanceLeadStatus, createInboundLead } from "@/modules/leads/service";

afterAll(() => sql.end({ timeout: 5 }));

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/** Everything in one transaction, rolled back: the list is shared with every other file. */
async function fixture(run: (tx: Tx) => Promise<void>) {
  const rollback = new Error("rollback fixture");
  try {
    await db.transaction(async (tx) => {
      await run(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

/**
 * The suite's database is Codefox's shape, whose meeting stages hold its own
 * words ("Discovery booked", "Discovery sat"); those read as its
 * renames of the neutral defaults. A test about an instance that renamed
 * nothing starts from the defaults.
 */
async function atShippedWords(tx: Tx) {
  for (const key of ["discovery_booked", "discovery_completed"]) {
    await tx.update(s.optionListItems).set({ label: defaultStageLabel(key) }).where(and(eq(s.optionListItems.list, "lead_stage"), eq(s.optionListItems.key, key)));
  }
}

async function admin(tx: Tx) {
  const id = newId("usr");
  await tx.insert(s.users).values({ id, email: `${id}@example.test`, name: "Admin", role: "admin" });
  return id;
}

/** The configuration plan, Decision 1: the eight stages are rows, in today's order and words. */
it("starts every instance on the stages it had, each with the role its key stands for", async () => {
  const stages = await leadStages(db);
  expect(stages.map((st) => st.key)).toEqual([...LEAD_STAGES]);
  expect(stages.map((st) => st.role)).toEqual([...LEAD_STAGE_ROLES]);
  for (const st of stages) expect(STAGE_KEY[st.role!]).toBe(st.key);
  expect(stages.find((st) => st.key === "discovery_completed")).toMatchObject({ label: "Discovery sat", position: 5, active: true });
  // The words every screen read before, as rows: since the defaults became the
  // neutral words, Codefox's two meeting words read as its own renames.
  expect((await getSettings(db)).leadStageLabels).toEqual(["discovery_booked=Discovery booked", "discovery_completed=Discovery sat"]);
  expect(ladderOf(stages)).toEqual(["new", "outreach_attempted", "contacted", "discovery_booked", "discovery_completed"]);
});

it("writes the words an instance had set as the stages' labels", async () => {
  const migration = readFileSync(path.join(process.cwd(), "src/db/migrations/0143_lead_stages.sql"), "utf8");
  // The rows the migration's INSERT would write, read as a SELECT: the leads' foreign key (0146) keeps the rows themselves.
  const insert = migration.slice(migration.indexOf("WITH configured"));
  const select = insert.replace(/INSERT INTO option_list_items \(list, key, label, position, role\)\n/, "").replace(/ON CONFLICT[^;]*;/, "");
  await fixture(async (tx) => {
    await tx
      .insert(s.appSettings)
      .values({ key: "lead_stage_labels", value: "discovery_booked=Site survey booked,discovery_completed=Survey done" })
      .onConflictDoUpdate({ target: s.appSettings.key, set: { value: "discovery_booked=Site survey booked,discovery_completed=Survey done" } });
    const rows = await tx.execute<{ coalesce: string }>(dsql.raw(`${select} ORDER BY 4`));
    expect(rows.map((r) => r.coalesce)).toEqual(["New", "Outreach attempted", "Contacted", "Site survey booked", "Survey done", "Converted", "Nurture", "Disqualified"]);
  });
});

// The full run read "discovery_completed=…" before "discovery_booked=…":
// the pairs came in the rows' order on disk, which an UPDATE changes.
it("lists the renamed stages in the list's order, whichever row was written last", async () => {
  await fixture(async (tx) => {
    const { and: both, eq: is } = await import("drizzle-orm");
    const booked = both(is(s.optionListItems.list, "lead_stage"), is(s.optionListItems.key, "discovery_booked"));
    const [row] = await tx.select({ label: s.optionListItems.label }).from(s.optionListItems).where(booked);
    await tx.update(s.optionListItems).set({ label: row!.label }).where(booked);
    const pairs = (await getSettings(tx)).leadStageLabels.map((p) => p.split("=")[0]);
    const order = (await leadStages(tx)).map((st) => st.key).filter((k) => pairs.includes(k));
    expect(pairs).toEqual(order);
  });
});

it("renames a stage everywhere its word is read, and back", async () => {
  await fixture(async (tx) => {
    await atShippedWords(tx);
    const by = await admin(tx);
    await changeOptionListItem(tx, by, { list: "lead_stage", key: "discovery_booked", label: "Site survey booked" });
    // The sales cycle's steps on the lead's side read the stage's word too (Keystone Estates).
    const { stepLabels } = await import("@/modules/milestones/pipeline-steps");
    expect((await stepLabels(tx)).get("discovery_booked")).toBe("Site survey booked");
    expect((await stepLabels(tx)).get("discovery_sat")).toBe(defaultStageLabel("discovery_completed"));
    // …and the opportunity's side the default pipeline's stage names (Meridian: "Negotiation" for "Contract out").
    const { defaultPipeline } = await import("@/modules/pipelines/service");
    const { and: both, eq: is } = await import("drizzle-orm");
    const pipeline = (await defaultPipeline(tx))!;
    await tx.update(s.pipelineStages).set({ name: "Contract out" }).where(both(is(s.pipelineStages.pipelineId, pipeline.id), is(s.pipelineStages.role, "negotiation")));
    await tx.update(s.pipelineStages).set({ name: "Confirmed" }).where(both(is(s.pipelineStages.pipelineId, pipeline.id), is(s.pipelineStages.isWon, true)));
    expect((await stepLabels(tx)).get("negotiation")).toBe("Contract out");
    expect((await stepLabels(tx)).get("won")).toBe("Confirmed");
    const settings = await getSettings(tx);
    expect(settings.leadStageLabels).toEqual(["discovery_booked=Site survey booked"]);
    expect(stageLabel(settings.leadStageLabels, "discovery_booked")).toBe("Site survey booked");
    expect((await listSettings(tx)).find((r) => r.key === "lead_stage_labels")?.value).toEqual(["discovery_booked=Site survey booked"]);
    const status = (await boardFields(tx, "leads")).find((f) => f.key === "status")!;
    expect(status.options.find((o) => o.value === "discovery_booked")?.label).toBe("Site survey booked");

    // The shipped word again is no rename at all.
    await changeOptionListItem(tx, by, { list: "lead_stage", key: "discovery_booked", label: defaultStageLabel("discovery_booked") });
    expect((await getSettings(tx)).leadStageLabels).toEqual([]);

    // set_setting lead_stage_labels is the list's other name: it writes the labels, and a stage left out goes back.
    await setSetting(tx, "lead_stage_labels", "contacted=Spoken to", by);
    expect((await leadStages(tx)).filter((st) => st.label !== stageLabel([], st.key)).map((st) => [st.key, st.label])).toEqual([["contacted", "Spoken to"]]);
    await setSetting(tx, "lead_stage_labels", "", by);
    expect((await getSettings(tx)).leadStageLabels).toEqual([]);
  });
});

it("moves a stage on the strip and on the ladder, and keeps the ended and parked ones off it", async () => {
  await fixture(async (tx) => {
    const by = await admin(tx);
    await changeOptionListItem(tx, by, { list: "lead_stage", key: "nurture", after: null });
    await changeOptionListItem(tx, by, { list: "lead_stage", key: "contacted", after: "new" });
    const stages = await leadStages(tx);
    expect(stages.map((st) => st.key)).toEqual(["nurture", "new", "contacted", "outreach_attempted", "discovery_booked", "discovery_completed", "converted", "disqualified"]);
    expect(ladderOf(stages)).toEqual(["new", "contacted", "outreach_attempted", "discovery_booked", "discovery_completed"]);
    const status = (await boardFields(tx, "leads")).find((f) => f.key === "status")!;
    expect(status.options.map((o) => o.value)).toEqual(stages.map((st) => st.key));
    expect(status.ladder).toEqual(ladderOf(stages));

    // Contacted now comes before Outreach attempted: a lead at Contacted moving there goes forward, so nothing asks.
    const brandId = newId("br");
    await tx.insert(s.brands).values({ id: brandId, slug: brandId, name: "Ladder" });
    const { leadId } = await createInboundLead(tx, { firstName: "Ladder", email: `${brandId}@example.test`, brandId, source: "manual", createSlaTask: false });
    await tx.update(s.leads).set({ status: "contacted" }).where(eq(s.leads.id, leadId));
    await advanceLeadStatus(tx, { leadId, to: "outreach_attempted", actorUserId: by });
    const [moved] = await tx
      .select({ after: s.auditEvents.after })
      .from(s.auditEvents)
      .where(and(eq(s.auditEvents.entityId, leadId), eq(s.auditEvents.action, "lead.stage_changed")));
    expect(moved?.after).toEqual({ status: "outreach_attempted" });
  });
});

it("refuses to archive a stage a feature depends on", async () => {
  await fixture(async (tx) => {
    const by = await admin(tx);
    // Corwin: the rest can go (lead-stage-archive.test.ts).
    await expect(changeOptionListItem(tx, by, { list: "lead_stage", key: "discovery_booked", archived: true })).rejects.toThrow(
      "“Discovery booked” can't be archived: the Meetings box and show rate count it; rename it instead.",
    );
    await expect(changeOptionListItem(tx, by, { list: "lead_stage", key: "contacted", label: "x".repeat(41) })).rejects.toThrow("1 to 40 characters");
    await expect(changeOptionListItem(tx, by, { list: "lead_stage", key: "contacted", label: "Discovery sat" })).rejects.toThrow("is already the name of the lead stage");
  });
});

/** Decision 3 (migration 0146): an admin adds a stage, a lead's status is text held to the list. */
it("adds a stage of the manager's own that leads move into by hand, and holds every status to the list", async () => {
  await fixture(async (tx) => {
    await atShippedWords(tx);
    const by = await admin(tx);
    await changeOptionListItem(tx, by, { list: "lead_stage", key: "Site survey", add: true, after: "contacted" });
    const stages = await leadStages(tx);
    expect(stages.find((st) => st.key === "site_survey")).toEqual({
      key: "site_survey", label: "Site survey", role: null, position: 4, active: true, pipeline: false, converts: false, onBoard: false,
    });
    expect(ladderOf(stages)).toEqual(["new", "outreach_attempted", "contacted", "site_survey", "discovery_booked", "discovery_completed"]);
    const status = (await boardFields(tx, "leads")).find((f) => f.key === "status")!;
    expect(status.options.find((o) => o.value === "site_survey")).toMatchObject({ label: "Site survey", droppable: true, onlyWhenHeld: false });

    const brandId = newId("br");
    await tx.insert(s.brands).values({ id: brandId, slug: brandId, name: "Survey" });
    const { leadId } = await createInboundLead(tx, { firstName: "Survey", email: `${brandId}@example.test`, brandId, source: "manual", createSlaTask: false });
    await advanceLeadStatus(tx, { leadId, to: "site_survey", actorUserId: by });
    expect((await tx.select({ status: s.leads.status }).from(s.leads).where(eq(s.leads.id, leadId)))[0]?.status).toBe("site_survey");
    await expect(advanceLeadStatus(tx, { leadId, to: "nowhere", actorUserId: by })).rejects.toThrow("is not a working lead stage");
    // "Ever reached" knows it (PROC-09, N5), and still does once the lead moves on and the stage is archived below.
    const { listLeads } = await import("@/modules/leads/repository");
    const { reachedStep } = await import("@/modules/leads/progression-stages");
    const reachedSurvey = async () => (await listLeads(tx, { stageReached: "site_survey" })).rows.map((r) => r.lead.id);
    expect(await reachedSurvey()).toEqual([leadId]);
    // Renamed, it reads under its own key everywhere the words are read.
    await changeOptionListItem(tx, by, { list: "lead_stage", key: "site_survey", label: "Survey on site" });
    expect((await getSettings(tx)).leadStageLabels).toEqual(["site_survey=Survey on site"]);
    // A stage of one's own can be archived; its leads move first (Corwin).
    await changeOptionListItem(tx, by, { list: "lead_stage", key: "site_survey", archived: true, moveTo: "contacted" });
    expect((await leadStages(tx)).find((st) => st.key === "site_survey")?.active).toBe(false);
    expect((await tx.select({ status: s.leads.status }).from(s.leads).where(eq(s.leads.id, leadId)))[0]?.status).toBe("contacted");
    expect(await reachedSurvey()).toEqual([leadId]);
    // The keys it takes: a lead stage of the instance's, archived too, an opportunity role, and the old names as their roles.
    const keys = (await leadStages(tx)).map((st) => st.key);
    expect(["site_survey", "proposal", "poc", "closed_won", "no_show", "nowhere"].map((v) => reachedStep(v, keys))).toEqual(["site_survey", "proposal", "trial", "won", "no_show", null]);

    const savepoint = async (run: () => Promise<unknown>) => {
      await tx.execute(dsql`SAVEPOINT status_on_list`);
      try {
        await run();
      } finally {
        await tx.execute(dsql`ROLLBACK TO SAVEPOINT status_on_list`);
      }
    };
    await expect(savepoint(() => tx.update(s.leads).set({ status: "nonsense" }).where(eq(s.leads.id, leadId)))).rejects.toThrow();
  });
});

/** PROC-04: where outreach ends and pipeline begins is the pipeline flag, and every split reads it. */
it("draws the outreach and pipeline line where a manager says the pipeline starts", async () => {
  const { touchSide } = await import("@/modules/reporting/outbound-calls");
  const { startPipelineAt } = await import("@/modules/settings/option-lists");
  // Migration 0144: today's line on every instance.
  expect((await leadStages(db)).filter((st) => st.pipeline).map((st) => st.role)).toEqual(["meeting_booked", "meeting_held", "converted"]);
  await fixture(async (tx) => {
    const by = await admin(tx);
    const brandId = newId("br");
    await tx.insert(s.brands).values({ id: brandId, slug: brandId, name: "Line" });
    const { leadId, contactId } = await createInboundLead(tx, { firstName: "Line", email: `${brandId}@example.test`, brandId, source: "manual", createSlaTask: false });
    await tx.update(s.leads).set({ status: "contacted" }).where(eq(s.leads.id, leadId));
    const side = async () => {
      const [row] = await tx.execute<{ side: string }>(dsql`SELECT ${touchSide(dsql`${contactId}`, dsql`NULL`, dsql`now()`)} AS side`);
      return row?.side;
    };
    expect(await side()).toBe("outreach");
    await startPipelineAt(tx, by, "contacted");
    expect((await leadStages(tx)).filter((st) => st.pipeline).map((st) => st.key)).toEqual(["contacted", "discovery_booked", "discovery_completed", "converted"]);
    expect(await side()).toBe("pipeline");
    await expect(startPipelineAt(tx, by, "nurture")).rejects.toThrow("The pipeline starts at a working stage or at the converted one");
  });
});

/** PROC-02: which stages a lead converts from is the converts flag; Codefox keeps the meeting-held stage alone. */
it("converts a lead from the stages a manager lets convert, and from no other", async () => {
  const { setStageConverts } = await import("@/modules/settings/option-lists");
  const { qualifyLead } = await import("@/modules/leads/service");
  // Migration 0145 on Codefox's instance (a brand and codefox-services), as db:seed writes it too.
  expect((await leadStages(db)).filter((st) => st.converts).map((st) => st.role)).toEqual(["meeting_held"]);
  await fixture(async (tx) => {
    const by = await admin(tx);
    const brandId = newId("br");
    await tx.insert(s.brands).values({ id: brandId, slug: brandId, name: "Convert" });
    const { leadId, contactId } = await createInboundLead(tx, { firstName: "Convert", email: `${brandId}@example.test`, companyName: `Convert ${brandId}`, brandId, source: "manual", createSlaTask: false });
    await tx.update(s.leads).set({ status: "contacted" }).where(eq(s.leads.id, leadId));
    const [pipeline] = await tx.select().from(s.pipelines).where(eq(s.pipelines.slug, "codefox-services"));
    const deal = { title: "Convert", pipelineId: pipeline!.id, contactId, currency: "USD", ownerId: by };
    await expect(qualifyLead(tx, { leadId, deal, actorUserId: by })).rejects.toThrow(
      "A lead converts to a deal only from the Discovery sat stage (this one is at Contacted).",
    );
    await setStageConverts(tx, by, "contacted", true);
    await expect(setStageConverts(tx, by, "nurture", true)).rejects.toThrow("A lead converts from a working stage");
    await setStageConverts(tx, by, "discovery_completed", false);
    await expect(setStageConverts(tx, by, "contacted", false)).rejects.toThrow("the only stage a lead converts from");
    const dealId = await qualifyLead(tx, { leadId, deal, actorUserId: by });
    expect(dealId).toMatch(/^dl_/);
  });
});

/** PROC-14, DEAL-06 (re-scan, B1): which stages are worked on the Opportunities board is a tick on the stage. */
it("works the ticked stages on the Opportunities board and leaves them out of the Leads bucket", async () => {
  const { setStageOnBoard } = await import("@/modules/settings/option-lists");
  const { listDiscoveryLeads, listLeads } = await import("@/modules/leads/repository");
  // Migration 0196 where a brand exists, as db:seed writes it too: both meeting stages.
  expect((await leadStages(db)).filter((st) => st.onBoard).map((st) => st.role)).toEqual(["meeting_booked", "meeting_held"]);
  await fixture(async (tx) => {
    const by = await admin(tx);
    const brandId = newId("br");
    await tx.insert(s.brands).values({ id: brandId, slug: brandId, name: "Board" });
    const { leadId } = await createInboundLead(tx, { firstName: "Board", email: `${brandId}@example.test`, brandId, source: "manual", createSlaTask: false });
    await tx.update(s.leads).set({ status: "contacted" }).where(eq(s.leads.id, leadId));
    const onBoard = async () => (await listDiscoveryLeads(tx, { brandId })).map((l) => l.id);
    const inBucket = async () => (await listLeads(tx, { bucket: true, query: `${brandId}@example.test` })).rows.map((r) => r.lead.id);
    expect(await onBoard()).toEqual([]);
    expect(await inBucket()).toEqual([leadId]);

    await setStageOnBoard(tx, by, "contacted", true);
    expect(await onBoard()).toEqual([leadId]);
    expect(await inBucket()).toEqual([]);
    await expect(setStageOnBoard(tx, by, "nurture", true)).rejects.toThrow("Only a working stage is worked on the board");

    await setStageOnBoard(tx, by, "contacted", false);
    expect(await inBucket()).toEqual([leadId]);
  });
});
