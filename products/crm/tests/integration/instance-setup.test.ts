import { afterAll, expect, it } from "vitest";
import { sql as dsql } from "drizzle-orm";
import { db, sql } from "@/db/client";
import * as s from "@/db/schema";
import { newId } from "@/common/ids";
import { applySetup, exportSetup, type Setup } from "@/modules/setup/service";

afterAll(() => sql.end({ timeout: 5 }));

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/** Everything in one transaction, rolled back: the setup is the instance's, shared with every other file. */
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

async function admin(tx: Tx) {
  const id = newId("usr");
  await tx.insert(s.users).values({ id, email: `${id}@setup.test`, name: "Setup admin", role: "admin" });
  return id;
}

const counts = async (tx: Tx) =>
  (await tx.execute<{ leads: number; deals: number; contacts: number }>(
    dsql`SELECT (SELECT count(*)::int FROM leads) AS leads, (SELECT count(*)::int FROM deals) AS deals, (SELECT count(*)::int FROM contacts) AS contacts`,
  ))[0];

it("exports a setup that, applied back to the same instance, changes nothing", () =>
  fixture(async (tx) => {
    const owner = await admin(tx);
    // A team dashboard and a private template travel; a private dashboard is its owner's.
    for (const [name, visibility, isTemplate] of [["Setup team board", "org", false], ["Setup template", "private", true], ["Setup mine", "private", false]] as const) {
      await tx.insert(s.dashboards).values({ id: newId("dsh"), name, visibility, isTemplate, ownerId: owner, widgets: [{ id: "wdg_1", kind: "builtin", title: "Funnel", config: { builtin: "sales_funnel" } }] });
    }
    const setup = await exportSetup(tx);
    expect(setup.dashboards.map((d) => d.name).filter((n) => n.startsWith("Setup "))).toEqual(["Setup team board", "Setup template"]);
    // Keyed by what never changes: the pipeline and its stages by slug, never by id.
    const [pipeline] = await tx.select().from(s.pipelines).where(dsql`slug = 'codefox-services'`);
    const stages = await tx.select({ id: s.pipelineStages.id }).from(s.pipelineStages).where(dsql`pipeline_id = ${pipeline!.id}`);
    for (const id of [pipeline!.id, ...stages.map((st) => st.id)]) expect(JSON.stringify(setup)).not.toContain(id);
    expect(setup.optionLists.some((o) => o.list.startsWith("milestone_step:codefox-services"))).toBe(true);
    const dry = await applySetup(tx, await admin(tx), JSON.stringify(setup), { dryRun: true });
    expect(dry.changes).toEqual([]);
  }));

it("previews every change, applies it in one go, and archives rather than deletes", () =>
  fixture(async (tx) => {
    const actor = await admin(tx);
    const before = await counts(tx);
    const setup: Setup = structuredClone(await exportSetup(tx));
    // A lead at Nurture, so the file cannot archive that stage.
    const [brand] = await tx.select({ id: s.brands.id }).from(s.brands).limit(1);
    const contact = newId("cnt");
    await tx.insert(s.contacts).values({ id: contact, firstName: "Held" });
    await tx.insert(s.leads).values({ id: newId("ld"), contactId: contact, brandId: brand!.id, source: "website", leadSource: "website", status: "nurture" as never });
    const held = await counts(tx);

    const stage = (key: string) => setup.optionLists.find((o) => o.list === "lead_stage" && o.key === key)!;
    stage("contacted").label = "Spoken to";
    stage("nurture").active = false;
    stage("new").active = false;
    setup.optionLists.push({ list: "disqualify_reason", key: "went_elsewhere", label: "Went elsewhere", position: 99, active: true, role: null, pipeline: false, converts: false, onBoard: false, templateId: null });
    setup.pipelines.push({ slug: "renewals", name: "Renewals", brand: setup.brands[0]!.slug, position: 5, active: true });
    setup.stages.push({
      pipeline: "renewals", slug: "due", name: "Due", position: 1, isWon: false, isLost: false, probability: 50,
      pulseHandoffTrigger: false, role: null, showsOwnName: true, color: null, rottingDays: null, needsCompany: false, active: true,
    });
    setup.optionLists.push({ list: "milestone_step:renewals", key: "renewal_call_held", label: "Renewal call held", position: 1, active: true, role: null, pipeline: false, converts: false, onBoard: false, templateId: null });
    setup.settings.connected_call_seconds = "45";

    const dry = await applySetup(tx, actor, setup, { dryRun: true });
    expect(dry.changes).toEqual(
      expect.arrayContaining([
        { part: "optionLists", key: "lead_stage/contacted", kind: "renamed", detail: "Contacted → Spoken to" },
        // Other files' leads share the database, so the count is at least ours.
        { part: "optionLists", key: "lead_stage/nurture", kind: "kept", detail: expect.stringMatching(/^holds \d+ leads?: move them to another stage first$/) },
        // A stage a rule asks for stays, as on the strip.
        { part: "optionLists", key: "lead_stage/new", kind: "kept", detail: "every new lead lands here" },
        { part: "optionLists", key: "disqualify_reason/went_elsewhere", kind: "added" },
        { part: "pipelines", key: "renewals", kind: "added" },
        { part: "stages", key: "renewals/due", kind: "added" },
        { part: "optionLists", key: "milestone_step:renewals/renewal_call_held", kind: "added" },
        { part: "settings", key: "connected_call_seconds", kind: "added" },
      ]),
    );
    expect(dry.changes).toHaveLength(8);
    expect(dry.summary.optionLists).toEqual({ renamed: 1, kept: 2, added: 2 });
    // A dry run writes nothing.
    expect(await applySetup(tx, actor, setup, { dryRun: true })).toEqual(dry);

    const done = await applySetup(tx, actor, setup, { dryRun: false });
    expect(done.changes).toEqual(dry.changes);
    // Applied: only the two stages it kept are left to say so.
    expect((await applySetup(tx, actor, setup, { dryRun: true })).changes).toEqual(dry.changes.filter((c) => c.kind === "kept"));
    const [renewals] = await tx.select().from(s.pipelines).where(dsql`slug = 'renewals'`);
    const [step] = await tx.select().from(s.optionListItems).where(dsql`list = ${`milestone_step:${renewals!.id}`}`);
    expect(step).toMatchObject({ key: "renewal_call_held", label: "Renewal call held" });
    const [audit] = await tx.select().from(s.auditEvents).where(dsql`action = 'configuration.applied' AND actor_user_id = ${actor}`);
    expect(audit?.after).toEqual({ summary: done.summary });

    // Archived, never deleted; records untouched.
    const unused = structuredClone(setup);
    unused.optionLists.find((o) => o.list === "disqualify_reason" && o.key === "went_elsewhere")!.active = false;
    expect((await applySetup(tx, actor, unused, { dryRun: false })).changes).toContainEqual({ part: "optionLists", key: "disqualify_reason/went_elsewhere", kind: "archived" });
    const [archived] = await tx.select().from(s.optionListItems).where(dsql`list = 'disqualify_reason' AND key = 'went_elsewhere'`);
    expect(archived?.active).toBe(false);
    expect(await counts(tx)).toEqual(held);
    expect(held!.leads).toBe(before!.leads + 1);
  }));

it("refuses a file that is not a setup, a setting it does not carry, and a value no setting takes", () =>
  fixture(async (tx) => {
    const actor = await admin(tx);
    const setup = await exportSetup(tx);
    await expect(applySetup(tx, actor, "{not json", { dryRun: true })).rejects.toThrow("not JSON");
    await expect(applySetup(tx, actor, { ...setup, format: "other" }, { dryRun: true })).rejects.toThrow("not a Fennec setup: format");
    await expect(applySetup(tx, actor, { ...setup, settings: { delivery_owner: "someone@else.test" } }, { dryRun: true })).rejects.toThrow(
      "does not carry the setting delivery_owner",
    );
    await expect(applySetup(tx, actor, { ...setup, settings: { currencies: "dollars" } }, { dryRun: true })).rejects.toThrow("The setting currencies");
    // A pipeline whose brand nobody has stops the whole apply, so nothing half-lands.
    const orphan = { ...setup, pipelines: [...setup.pipelines, { slug: "orphan", name: "Orphan", brand: "nobody", position: 9, active: true }] };
    await expect(applySetup(tx, actor, orphan, { dryRun: false })).rejects.toThrow("names the brand nobody");
  }));

// The smoke test: a plumber's setup copied to a new instance arrived
// without the board view everyone used or the month's target. The team's
// views and targets travel; a person's own view and a rep's target do not.
it("carries the team's views and targets, and leaves a person's own behind", () =>
  fixture(async (tx) => {
    const owner = await admin(tx);
    await tx.insert(s.savedViews).values([
      { id: newId("vw"), list: "deals", name: "Setup by owner", query: "group=owner", ownerId: owner, visibility: "org" },
      { id: newId("vw"), list: "leads", name: "Setup mine", query: "status=new", ownerId: owner, visibility: "private" },
    ]);
    await tx.insert(s.salesTargets).values([
      { id: newId("tgt"), ownerId: null, period: "month", periodStart: "2031-10-01", currency: "GBP", targetValueCentimes: 2_000_000n },
      { id: newId("tgt"), ownerId: owner, period: "month", periodStart: "2031-10-01", currency: "GBP", targetValueCentimes: 500_000n },
    ]);
    const setup = await exportSetup(tx);
    expect(setup.savedViews.filter((v) => v.name.startsWith("Setup "))).toEqual([{ list: "deals", name: "Setup by owner", query: "group=owner" }]);
    expect(setup.targets.filter((t) => t.periodStart === "2031-10-01")).toEqual([
      { period: "month", periodStart: "2031-10-01", currency: "GBP", measure: null, targetValueCentimes: "2000000", targetValue: null },
    ]);
    expect((await applySetup(tx, owner, setup, { dryRun: true })).changes).toEqual([]);

    // On an instance that has neither, the preview names both, and applying writes them.
    await tx.delete(s.savedViews).where(dsql`name = 'Setup by owner'`);
    await tx.delete(s.salesTargets).where(dsql`period_start = '2031-10-01' AND owner_id IS NULL`);
    const dry = await applySetup(tx, owner, setup, { dryRun: true });
    expect(dry.changes).toEqual(
      expect.arrayContaining([
        { part: "savedViews", key: "deals/Setup by owner", kind: "added" },
        { part: "targets", key: "month/2031-10-01/GBP/revenue", kind: "added" },
      ]),
    );
    await applySetup(tx, owner, setup, { dryRun: false });
    const [view] = await tx.select().from(s.savedViews).where(dsql`name = 'Setup by owner'`);
    expect(view).toMatchObject({ list: "deals", query: "group=owner", visibility: "org" });
    const [target] = await tx.select().from(s.salesTargets).where(dsql`period_start = '2031-10-01' AND owner_id IS NULL`);
    expect(target?.targetValueCentimes).toBe(2_000_000n);
    expect((await applySetup(tx, owner, setup, { dryRun: true })).changes).toEqual([]);
  }));

// Soft-launch test: with a calling target set, the downloaded file was refused by Apply on the same
// instance, because a count target has no currency and the file's rule asked for three letters.
it("applies a file that carries a calling target, which has no currency", () =>
  fixture(async (tx) => {
    const owner = await admin(tx);
    const measure = { object: "call", measure: { fn: "count" }, filters: [{ op: "is", field: "direction", value: "outbound" }], dateRange: { field: "startedAt", preset: "all_time" } };
    await tx.delete(s.salesTargets).where(dsql`owner_id IS NULL AND period = 'day'`);
    await tx.insert(s.salesTargets).values({ id: newId("tgt"), ownerId: null, period: "day", periodStart: null, currency: "", measure, targetValue: "30" });
    const file = JSON.stringify(await exportSetup(tx));
    expect((await applySetup(tx, owner, file, { dryRun: true })).changes).toEqual([]);
  }));

// Smoke test: a team view filtered by owner carried `owner=usr_…`, an
// id no other instance has. The file names the owner by address and the
// pipeline by slug; applied, what names nobody here is dropped and said.
it("names a team view's owner by address and pipeline by slug, and drops what this instance lacks", () =>
  fixture(async (tx) => {
    const owner = await admin(tx);
    const [pipeline] = await tx.select().from(s.pipelines).where(dsql`slug = 'codefox-services'`);
    await tx.insert(s.savedViews).values([
      { id: newId("vw"), list: "deals", name: "Setup ana's", query: `pipeline=codefox-services&owner=${owner}&view=board`, ownerId: owner, visibility: "org" },
      { id: newId("vw"), list: "deals", name: "Setup by id", query: `pipeline=${pipeline!.id}`, ownerId: owner, visibility: "org" },
    ]);
    const setup = await exportSetup(tx);
    const views = setup.savedViews.filter((v) => v.name.startsWith("Setup "));
    expect(views.map((v) => v.query)).toEqual([
      `pipeline=codefox-services&owner=${encodeURIComponent(`${owner}@setup.test`)}&view=board`,
      "pipeline=codefox-services",
    ]);
    // The same instance: nothing changes and nothing is dropped.
    expect(await applySetup(tx, owner, setup, { dryRun: true })).toMatchObject({ changes: [], warnings: [] });

    // Another instance: the person and the pipeline are not there.
    const elsewhere: Setup = structuredClone(setup);
    elsewhere.savedViews = [
      { list: "deals", name: "Setup moved", query: "pipeline=nowhere&owner=ana%40elsewhere.test&view=board" },
      // An older file, owner by id.
      { list: "leads", name: "Setup old file", query: "owner=usr_gone&status=new" },
      // A stage this instance's pipeline has, and one it lacks (NEW-5).
      { list: "deals", name: "Setup stage kept", query: "pipeline=codefox-services&stage=poc" },
      { list: "deals", name: "Setup stage gone", query: "pipeline=codefox-services&stage=site-survey&view=board" },
    ];
    const dry = await applySetup(tx, owner, elsewhere, { dryRun: true });
    expect(dry.warnings).toEqual([
      "Team view “Setup moved”: owner filter dropped: no person ana@elsewhere.test here.",
      "Team view “Setup moved”: pipeline filter dropped: no pipeline nowhere here.",
      "Team view “Setup old file”: owner filter dropped: no person usr_gone here.",
      "Team view “Setup stage gone”: stage filter dropped: no stage site-survey in pipeline codefox-services here.",
    ]);
    await applySetup(tx, owner, elsewhere, { dryRun: false });
    const stored = await tx.select({ name: s.savedViews.name, query: s.savedViews.query }).from(s.savedViews).where(dsql`name IN ('Setup moved', 'Setup old file', 'Setup stage kept', 'Setup stage gone')`).orderBy(s.savedViews.name);
    expect(stored).toEqual([
      { name: "Setup moved", query: "view=board" },
      { name: "Setup old file", query: "status=new" },
      { name: "Setup stage gone", query: "pipeline=codefox-services&view=board" },
      { name: "Setup stage kept", query: "pipeline=codefox-services&stage=poc" },
    ]);

    // An older file naming a person here by id still applies, stored by their id.
    const older: Setup = structuredClone(setup);
    older.savedViews = [{ list: "deals", name: "Setup ana's", query: `owner=${owner}` }];
    expect((await applySetup(tx, owner, older, { dryRun: false })).warnings).toEqual([]);
    const [kept] = await tx.select({ query: s.savedViews.query }).from(s.savedViews).where(dsql`name = 'Setup ana''s'`);
    expect(kept?.query).toBe(`owner=${owner}`);
  }));

it("checks a team view's own-field filters against the fields here or in the file, and drops what does not translate", () =>
  fixture(async (tx) => {
    const owner = await admin(tx);
    const setup: Setup = structuredClone(await exportSetup(tx));
    const field = (key: string, type: string, extra: Partial<Setup["customFields"][number]> = {}) => ({
      entity: "deal", key, label: key, type, options: [], inList: false, position: 0, target: null, active: true, ...extra,
    });
    setup.customFields.push(
      field("setup_job", "select", { options: [{ value: "emergency", label: "Emergency" }] }),
      field("setup_site", "relation", { target: "company" }),
    );
    setup.savedViews = [
      { list: "deals", name: "Setup cf kept", query: "cf.setup_job=emergency&view=board&group=cf.setup_job" },
      { list: "deals", name: "Setup cf by label", query: "cf.setup_job=Emergency" },
      { list: "deals", name: "Setup cf option gone", query: "cf.setup_job=install&view=board" },
      { list: "deals", name: "Setup cf field gone", query: "cf.setup_retainer=USD&group=cf.setup_retainer" },
      { list: "deals", name: "Setup cf record gone", query: "cf.setup_site=cmp_elsewhere" },
    ];
    const dry = await applySetup(tx, owner, setup, { dryRun: true });
    expect(dry.warnings.filter((w) => w.startsWith("Team view “Setup cf"))).toEqual([
      "Team view “Setup cf option gone”: cf.setup_job dropped: “install” is not a value of that field here.",
      "Team view “Setup cf field gone”: cf.setup_retainer dropped: no field setup_retainer here.",
      "Team view “Setup cf field gone”: group dropped: no field setup_retainer here.",
      "Team view “Setup cf record gone”: cf.setup_site dropped: no company cmp_elsewhere here.",
    ]);
    await applySetup(tx, owner, setup, { dryRun: false });
    const stored = await tx
      .select({ name: s.savedViews.name, query: s.savedViews.query })
      .from(s.savedViews)
      .where(dsql`name LIKE 'Setup cf %'`)
      .orderBy(s.savedViews.name);
    expect(stored).toEqual([
      { name: "Setup cf by label", query: "cf.setup_job=Emergency" },
      { name: "Setup cf field gone", query: "" },
      { name: "Setup cf kept", query: "view=board&group=cf.setup_job&cf.setup_job=emergency" },
      { name: "Setup cf option gone", query: "view=board" },
      { name: "Setup cf record gone", query: "" },
    ]);
  }));
