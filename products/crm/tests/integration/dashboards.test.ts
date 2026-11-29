import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { and, eq, inArray } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";

/**
 * Dashboards people build, on real Postgres: who sees and changes which, the
 * version check, templates, copies, the audit trail, and the widgets counted
 * under the dashboard's filters (Bastian's PRD, section 6, and the
 * Part D acceptance tests).
 *
 * The widgets count on the read-only reports pool, which cannot see an open
 * transaction's rows, so the fixtures are committed and removed in afterAll.
 * The numbers asserted are scoped to Rena, an owner made for this file.
 */
const savedZone = process.env.BUSINESS_TIMEZONE;
process.env.BUSINESS_TIMEZONE = "Asia/Dubai";

describe("dashboards", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let reportsDb: typeof import("@/db/client").reportsDb;
  let schema: typeof import("@/db/schema");
  let service: typeof import("@/modules/dashboards/service");
  let widgets: typeof import("@/modules/dashboards/widgets");
  let spec: typeof import("@/modules/dashboards/spec");
  let templates: typeof import("@/modules/dashboards/templates");
  let builtins: typeof import("@/modules/dashboards/builtins");
  let listReportRecords: typeof import("@/modules/reporting/aggregate").listReportRecords;
  let runtime: typeof import("@/mcp/runtime");
  let buildServer: typeof import("@/mcp/server").buildServer;

  const brandId = newId("br");
  const admin = { id: newId("usr"), role: "admin" as const };
  const rena = { id: newId("usr"), role: "member" as const };
  const bo = { id: newId("usr"), role: "member" as const };
  const companyId = newId("cmp");
  const made = { contacts: [] as string[], leads: [] as string[], pipelines: [] as string[] };

  beforeAll(async () => {
    ({ db, sql, reportsDb } = await import("@/db/client"));
    schema = await import("@/db/schema");
    service = await import("@/modules/dashboards/service");
    widgets = await import("@/modules/dashboards/widgets");
    spec = await import("@/modules/dashboards/spec");
    templates = await import("@/modules/dashboards/templates");
    builtins = await import("@/modules/dashboards/builtins");
    ({ listReportRecords } = await import("@/modules/reporting/aggregate"));
    runtime = await import("@/mcp/runtime");
    ({ buildServer } = await import("@/mcp/server"));

    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Board Brand" });
    await db.insert(schema.users).values([
      { id: admin.id, email: `${admin.id}@board.test`, name: "Ada Board", role: "admin" },
      { id: rena.id, email: `${rena.id}@board.test`, name: "Rena Board", role: "member" },
      { id: bo.id, email: `${bo.id}@board.test`, name: "Bo Board", role: "member" },
    ]);
    await db.insert(schema.companies).values({ id: companyId, name: "Board One" });
    // Rena's leads: three in September from a referral, one in September from
    // LinkedIn, and one each side of September's midnights in Dubai.
    const lead = async (at: string, leadSource: string) => {
      const contactId = newId("cnt");
      const id = newId("lead");
      made.contacts.push(contactId);
      made.leads.push(id);
      await db.insert(schema.contacts).values({ id: contactId, firstName: `Lead ${made.leads.length}`, lastName: "Board", companyId });
      await db.insert(schema.leads).values({ id, contactId, companyId, brandId, ownerId: rena.id, createdAt: new Date(at), leadSource });
    };
    await lead("2026-09-02T08:00:00Z", "Referral");
    await lead("2026-09-15T08:00:00Z", "referral");
    await lead("2026-09-30T19:30:00Z", "Referral"); // 23:30 in Dubai: September
    await lead("2026-09-20T08:00:00Z", "LinkedIn");
    await lead("2026-08-31T20:30:00Z", "Referral"); // 00:30 in Dubai: September
    await lead("2026-09-30T20:30:00Z", "Referral"); // 00:30 in Dubai: October
    await lead("2026-08-10T08:00:00Z", "Referral");
    // Loading the MCP runtime takes a while on a busy machine.
  }, 60_000);

  afterAll(async () => {
    const people = [admin.id, rena.id, bo.id];
    await db.delete(schema.dashboards).where(inArray(schema.dashboards.ownerId, people));
    await db.delete(schema.auditEvents).where(inArray(schema.auditEvents.actorUserId, people));
    if (made.pipelines.length) {
      await db.delete(schema.analyticsEvents).where(inArray(schema.analyticsEvents.pipelineId, made.pipelines));
      await db.delete(schema.deals).where(inArray(schema.deals.pipelineId, made.pipelines));
      await db.delete(schema.pipelines).where(inArray(schema.pipelines.id, made.pipelines));
    }
    await db.delete(schema.leads).where(inArray(schema.leads.id, made.leads));
    await db.delete(schema.contacts).where(inArray(schema.contacts.id, made.contacts));
    await db.delete(schema.companies).where(eq(schema.companies.id, companyId));
    await db.delete(schema.users).where(inArray(schema.users.id, people));
    await db.delete(schema.brands).where(eq(schema.brands.id, brandId));
    if (savedZone === undefined) delete process.env.BUSINESS_TIMEZONE;
    else process.env.BUSINESS_TIMEZONE = savedZone;
    await reportsDb().$client.end({ timeout: 5 });
    await sql.end({ timeout: 5 });
  });

  const create = (viewer: { id: string; role: "admin" | "member" }, input: Parameters<typeof service.createDashboard>[2]) =>
    db.transaction((tx) => service.createDashboard(tx, viewer, input));
  const update = (
    viewer: { id: string; role: "admin" | "member" },
    id: string,
    input: Parameters<typeof service.updateDashboard>[3],
  ) => db.transaction((tx) => service.updateDashboard(tx, viewer, id, input));
  const refusal = async (run: Promise<unknown>) => {
    try {
      await run;
    } catch (err) {
      return (err as Error).message;
    }
    throw new Error("expected a refusal");
  };

  it("creates a dashboard from every template, leaving out only what this instance cannot show", async () => {
    for (const template of templates.TEMPLATE_KEYS) {
      const { id, dropped } = await create(rena, { template });
      const dashboard = await service.getDashboard(db, id, rena);
      const shown = templates.templateByKey(template, builtins.aiOn())!;
      expect(dashboard.name).toBe(shown.name);
      expect(dashboard.visibility).toBe("private");
      expect(dashboard.widgets.every((w) => w.kind !== "unparsed")).toBe(true);
      // Calls are the only report a template holds that an instance may lack.
      const calls = shown.widgets.filter((w) => w.kind === "report" && w.config.query.object === "call").map((w) => w.title);
      expect(dropped.every((title) => calls.includes(title))).toBe(true);
      const ids = dashboard.widgets.map((w) => w.id);
      expect(new Set(ids).size).toBe(ids.length);
      if (template === "my_performance") expect(dashboard.filters).toEqual({ owner: "me" });
    }
  });

  it("refuses a save made against a version that has since changed", async () => {
    const { id } = await create(rena, { name: "Two tabs" });
    expect(await update(rena, id, { version: 1, name: "First tab" })).toEqual({ version: 2 });
    expect(await refusal(update(rena, id, { version: 1, name: "Second tab" }))).toBe(
      "First tab was changed since version 1 (it is at version 2 now): reload it and make your change again.",
    );
    expect((await service.getDashboard(db, id, rena)).name).toBe("First tab");
  });

  it("keeps a private dashboard from everyone else, a manager included, with one sentence for both", async () => {
    const { id } = await create(rena, { name: "Rena's own" });
    for (const viewer of [bo, admin]) {
      expect(await refusal(service.getDashboard(db, id, viewer))).toBe(`No dashboard ${id} that you can see.`);
      expect((await service.listDashboards(db, viewer)).map((d) => d.id)).not.toContain(id);
    }
    expect(await refusal(service.getDashboard(db, "dsh_nothing", bo))).toBe("No dashboard dsh_nothing that you can see.");
  });

  // Part D: an admin publishes; another user sees it, copies it and edits the
  // copy without changing the original; a non-admin cannot publish.
  it("lets only a manager publish, and everyone else copy and change the copy", async () => {
    expect(await refusal(create(rena, { name: "For everyone", visibility: "org" }))).toBe(
      "Only managers publish a dashboard for others, so yours stays private. To share it, ask a manager to build or publish one for the team.",
    );
    const own = await create(rena, { name: "Mine" });
    expect(await refusal(update(rena, own.id, { version: 1, visibility: "admins" }))).toContain("Only managers publish");

    const published = await create(admin, { template: "lead_generation", name: "Team leads" });
    expect(await update(admin, published.id, { version: 1, visibility: "org" })).toEqual({ version: 2 });
    const original = await service.getDashboard(db, published.id, bo);
    expect(original).toMatchObject({ name: "Team leads", visibility: "org", canEdit: false, canDelete: false });
    expect((await service.listDashboards(db, bo)).find((d) => d.id === published.id)).toMatchObject({ mine: false });
    expect(await refusal(update(bo, published.id, { version: 2, name: "Bo's now" }))).toBe(
      "Only the owner of Team leads changes it: copy it to make your own.",
    );

    const copy = await create(bo, { copyOf: published.id });
    const copied = await service.getDashboard(db, copy.id, bo);
    expect(copied).toMatchObject({ name: "Copy of Team leads", visibility: "private", ownerId: bo.id, canEdit: true });
    expect(copied.widgets).toEqual(original.widgets);
    await update(bo, copy.id, { version: 1, name: "Bo's leads", widgets: copied.widgets.slice(1) });
    const after = await service.getDashboard(db, published.id, admin);
    expect(after.name).toBe("Team leads");
    expect(after.version).toBe(2);
    expect(after.widgets).toEqual(original.widgets);
  });

  it("shows a member's org dashboard to another member, and lets a manager delete it but not change its level", async () => {
    // Published while its owner was an admin; they are a member now.
    const id = newId("dsh");
    await db.insert(schema.dashboards).values({ id, name: "Old shared", ownerId: rena.id, visibility: "org", widgets: [] });
    expect((await service.getDashboard(db, id, bo)).name).toBe("Old shared");
    // Narrowing their own is still the owner's; widening it again would be publishing.
    expect(await refusal(update(admin, id, { version: 1, visibility: "private" }))).toBe(
      "Only the dashboard's owner changes who sees it.",
    );
    expect(await refusal(db.transaction((tx) => service.deleteDashboard(tx, bo, id)))).toContain("deletes it");
    await db.transaction((tx) => service.deleteDashboard(tx, admin, id));
    expect(await refusal(service.getDashboard(db, id, admin))).toBe(`No dashboard ${id} that you can see.`);
    const [audit] = await db
      .select()
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.entityId, id), eq(schema.auditEvents.action, "dashboard.deleted")));
    // The whole row, so a delete can be put back by hand.
    expect(audit).toMatchObject({ actorUserId: admin.id, entityType: "dashboard", after: null });
    expect(audit!.before).toMatchObject({ name: "Old shared", ownerId: rena.id, visibility: "org", widgets: [], filters: {}, version: 1 });
  });

  it("keeps a stored widget that no longer parses when it is sent back unchanged, and refuses one that changed", async () => {
    const stale = { id: "wdg_1", kind: "builtin", title: "Retired", w: 6, config: { builtin: "retired_panel" } };
    const id = newId("dsh");
    await db.insert(schema.dashboards).values({ id, name: "Stale", ownerId: rena.id, widgets: [stale] });
    const [kept] = (await service.getDashboard(db, id, rena)).widgets;
    expect(kept).toMatchObject({ kind: "unparsed", raw: stale });
    const note = { kind: "text", title: "Note", w: 4, config: { text: "Hello" } };
    expect(await update(rena, id, { version: 1, widgets: [note, stale] })).toEqual({ version: 2 });
    const saved = (await service.getDashboard(db, id, rena)).widgets;
    expect(saved.map((w) => w.id)).toEqual(["wdg_2", "wdg_1"]);
    expect(saved[1]).toMatchObject({ kind: "unparsed", raw: stale });
    expect(await refusal(update(rena, id, { version: 2, widgets: [{ ...stale, title: "Renamed" }] }))).toContain(
      "widgets.0.config.builtin",
    );
    const twice = { ...note, id: "wdg_5" };
    expect(await refusal(update(rena, id, { version: 2, widgets: [twice, twice] }))).toBe(
      "widgets.1.id: wdg_5 is used twice; every widget needs its own id.",
    );
  });

  it("saves a reorder that sends back an unavailable report widget as get_dashboard parsed it", async () => {
    // Stored the way templates store a count: without the measure parsing adds.
    const gone = { id: "wdg_1", kind: "report", title: "By nothing", w: 6, config: { query: { object: "lead", groupBy: { field: "nope" } }, viz: "bar" } };
    const note = { id: "wdg_2", kind: "text", title: "Note", w: 4, config: { text: "Hello" } };
    const id = newId("dsh");
    await db.insert(schema.dashboards).values({ id, name: "Reorder", ownerId: rena.id, widgets: [gone, note] });
    const read = (await service.getDashboard(db, id, rena)).widgets;
    expect(read[0]).toMatchObject({ kind: "report", config: { query: { measure: { fn: "count" } } } });
    expect(await update(rena, id, { version: 1, widgets: [read[1], read[0]] })).toEqual({ version: 2 });
    expect((await service.getDashboard(db, id, rena)).widgets.map((w) => w.id)).toEqual(["wdg_2", "wdg_1"]);
    // Changed, it is checked again and refused by path.
    expect(await refusal(update(rena, id, { version: 2, widgets: [{ ...gone, title: "Renamed" }] }))).toContain(
      "widgets.0.config.query: ",
    );
  });

  // Part D on every widget: pipeline conversion counts what entered a stage
  // within the dashboard's period on the business clock, not back from now.
  it("counts what entered a pipeline's stage within last month, midnight to midnight in Dubai", async () => {
    const pipelineId = newId("pip");
    const slug = pipelineId.replace("_", "-");
    const stageId = newId("stg");
    made.pipelines.push(pipelineId);
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug, name: "Board pipeline" });
    await db.insert(schema.pipelineStages).values([
      { id: stageId, pipelineId, name: "Call", slug: "call", position: 0 },
      { id: newId("stg"), pipelineId, name: "Won", slug: "won", position: 1, isWon: true },
      { id: newId("stg"), pipelineId, name: "Lost", slug: "lost", position: 2, isLost: true },
    ]);
    // 01: in Dubai count; does not.
    for (const at of ["2026-08-31T21:00:00Z", "2026-09-03T08:00:00Z", "2026-10-02T08:00:00Z"]) {
      const dealId = newId("dl");
      await db.insert(schema.deals).values({ id: dealId, pipelineId, stageId, contactId: made.contacts[0]!, title: `Entered ${at}` });
      await db.insert(schema.analyticsEvents).values({ id: newId("evt"), eventType: "deal_created", dealId, pipelineId, stageId, occurredAt: new Date(at) });
    }
    const widget = { id: "wdg_1", kind: "builtin", title: "Conversion", w: 12, config: { builtin: "pipeline_conversion", params: { pipeline: slug } } };
    const out = (await run(widget, { range: "last_month" }).out) as { data: { stages: Array<{ stageId: string }> } };
    expect(out.data.stages.find((s) => s.stageId === stageId)).toMatchObject({ openCount: 3, enteredInPeriod: 2 });
  });

  const run = (widget: unknown, filters: Record<string, unknown>, now = new Date("2026-10-05T08:00:00Z"), viewer = rena) => {
    const parsed = spec.parseWidgets([widget])[0]!;
    const resolved = widgets.resolveFilters(spec.dashboardFiltersSchema.parse(filters), {
      userId: viewer.id,
      now,
      fiscalYearStartMonth: 1,
    });
    return { parsed, resolved, out: widgets.runWidget(parsed, { db, userId: viewer.id, resolved, now, cache: new Map() }) };
  };
  const leadsCount = (config: Record<string, unknown> = {}) => ({
    id: "wdg_1",
    kind: "report",
    title: "Leads",
    w: 3,
    config: { query: { object: "lead", dateRange: { field: "createdAt", preset: "this_week" } }, viz: "number", ...config },
  });

  // Part D: "Last month" covers 00: 00:00 on the
  // business clock; a widget with its own period keeps it; filtering by lead
  // source Referral shows only referral leads; clicking the number lists
  // exactly as many records as it said.
  it("counts last month on the business clock, by lead source, and lists exactly the records it counted", async () => {
    const all = await run(leadsCount(), { range: "last_month", owner: "me" }).out;
    expect(all).toMatchObject({ kind: "report", result: { kind: "metric", value: 5 } });

    const { parsed, resolved, out } = run(leadsCount(), { range: "last_month", owner: "me", leadSource: "Referral", compare: true });
    const referral = await out;
    expect(referral).toMatchObject({ kind: "report", result: { kind: "metric", value: 4 }, previous: { kind: "metric", value: 1 } });
    const query = widgets.widgetQuery(parsed as never, resolved);
    expect(query.dateRange).toEqual({ field: "createdAt", from: "2026-09-01", to: "2026-09-30" });
    const records = await listReportRecords(db, query, { limit: 200 }, { userId: rena.id });
    expect(records.total).toBe(4);
    expect(records.rows).toHaveLength(4);

    // Its own period: this week holds none of Rena's leads.
    const own = await run(leadsCount({ ownPeriod: true }), { range: "last_month", owner: "me" }).out;
    expect(own).toMatchObject({ result: { kind: "metric", value: 0 } });
  });

  it("answers unavailable, never zero, for a field this instance does not have", async () => {
    const widget = {
      id: "wdg_1",
      kind: "report",
      title: "By nothing",
      w: 6,
      config: { query: { object: "lead", groupBy: { field: "nope" } }, viz: "bar" },
    };
    const out = await run(widget, {}).out;
    expect(out.kind).toBe("unavailable");
    expect((out as { reason: string }).reason).toContain("Unavailable: nope.");
  });

  it("counts the connect rate as Reports' Calls tab does: conversations of 30 seconds or more over outreach calls, the rep's, in the period", async () => {
    // Rena calls her first lead (New) three times in September: a 2-second pickup CloudTalk left at
    // call_connected, a 45-second conversation, and no answer.
    const call = (talkTimeSec: number, outcome: "call_connected" | "no_answer", at: string) => ({
      id: newId("call"),
      provider: "cloudtalk",
      providerCallId: newId("ct"),
      direction: "outbound" as const,
      ownerId: rena.id,
      contactId: made.contacts[0]!,
      outcome,
      connected: talkTimeSec > 0,
      talkTimeSec,
      payload: {},
      startedAt: new Date(at),
    });
    const calls = [
      call(2, "call_connected", "2026-09-10T08:00:00Z"),
      call(45, "call_connected", "2026-09-11T08:00:00Z"),
      call(0, "no_answer", "2026-09-12T08:00:00Z"),
    ];
    await db.insert(schema.calls).values(calls);
    try {
      const widget = { id: "wdg_1", kind: "builtin", title: "Connect rate", w: 3, config: { builtin: "connect_rate" } };
      expect(await run(widget, { range: "last_month", owner: "me", compare: true }).out).toMatchObject({
        kind: "builtin",
        data: { builtin: "connect_rate", calls: { made: 3, connected: 1, connectRate: 1 / 3 }, previous: { made: 0, connectRate: null } },
      });
      expect(await run(widget, { range: "last_month", owner: bo.id }).out).toMatchObject({ data: { calls: { made: 0, connectRate: null } } });
      expect(await run(widget, { range: "this_month", owner: "me" }).out).toMatchObject({ data: { calls: { made: 0 } } });
    } finally {
      await db.delete(schema.calls).where(inArray(schema.calls.id, calls.map((c) => c.id)));
    }
  });

  it("runs every builtin this instance offers, and says an AI panel is unavailable while AI is off", async () => {
    const offered = new Set(builtins.availableBuiltins());
    for (const builtin of spec.BUILTIN_IDS) {
      const out = await run({ id: "wdg_1", kind: "builtin", title: builtin, w: 6, config: { builtin } }, {}, new Date()).out;
      if (offered.has(builtin)) expect(out, builtin).toMatchObject({ kind: "builtin", data: { builtin } });
      else expect(out, builtin).toMatchObject({ kind: "unavailable" });
    }
    // Each builtin on a cache of its own, so the standup numbers read the period eleven times over.
  }, 30_000);

  it("gives a widget that misses the deadline {error: timeout}, and the others their numbers", async () => {
    const slow = { execute: () => new Promise((resolve) => setTimeout(() => resolve([]), 500)) } as unknown as DbOrTx;
    const resolved = widgets.resolveFilters({}, { userId: rena.id, now: new Date(), fiscalYearStartMonth: 1 });
    const parsed = spec.parseWidgets([leadsCount(), { id: "wdg_2", kind: "text", title: "Note", w: 4, config: { text: "Hi" } }]);
    const out = await widgets.runDashboardWidgets(parsed, { db, reports: slow, userId: rena.id, resolved, now: new Date(), cache: new Map() }, 50);
    expect(out.map((w) => w.data)).toEqual([{ kind: "error", error: "timeout" }, { kind: "text", text: "Hi" }]);
  });

  it("serves the five tools to a member's key through the real binding, as that member", async () => {
    const caller = { userId: rena.id, role: "member" };
    const server = buildServer(runtime.crm, runtime.buildWriteLayer(caller), caller);
    const client = new Client({ name: "dashboards", version: "0.0.0" });
    const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverEnd), client.connect(clientEnd)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text?: string }> };
      const text = res.content[0]?.text ?? "";
      return res.isError ? text : JSON.parse(text);
    };

    const { id } = await call("create_dashboard", { name: "Agent's", widgets: [leadsCount()] });
    const read = await call("get_dashboard", { dashboardId: id, withData: true, filters: { range: "last_month", owner: "me" } });
    const lastMonth = (await import("@/modules/dashboards/period")).dashboardWindow({ range: "last_month" }, new Date(), 1);
    expect(read).toMatchObject({ name: "Agent's", version: 1, period: lastMonth });
    expect(read.widgets[0]).toMatchObject({ id: "wdg_1", hints: [], data: { kind: "report" } });
    expect(await call("update_dashboard", { dashboardId: id, version: 1, visibility: "org" })).toBe(
      "update_dashboard refused: Only managers publish a dashboard for others, so yours stays private. To share it, ask a manager to build or publish one for the team.",
    );
    expect(await call("delete_dashboard", { dashboardId: id, confirm: id })).toEqual({ ok: true });
    expect(await call("get_dashboard", { dashboardId: id })).toBe(`get_dashboard refused: No dashboard ${id} that you can see.`);
    const listed = await call("list_dashboards", {});
    expect(listed.catalog.templates.map((t: { key: string }) => t.key)).toEqual([...templates.TEMPLATE_KEYS]);

    // Tabs ride on create, get and update (Corwin).
    const tabs = [
      { id: "tab_1", name: "Pipeline" },
      { id: "tab_2", name: "Leads" },
    ];
    const tabbed = await call("create_dashboard", { name: "Tabbed", tabs, widgets: [{ ...leadsCount(), tab: "tab_2" }] });
    expect(await call("get_dashboard", { dashboardId: tabbed.id })).toMatchObject({ tabs, widgets: [{ tab: "tab_2" }] });
    expect(await call("update_dashboard", { dashboardId: tabbed.id, version: 1, tabs: tabs.slice(0, 1) })).toEqual({ version: 2 });
    const [moved] = (await call("get_dashboard", { dashboardId: tabbed.id })).widgets;
    expect(moved.tab).toBeUndefined();
    await client.close();
  });

  // Corwin: dashboards catch up with Twenty's tabs, pie, list widget and second grouping.
  describe("tabs, a pie, a list and a second grouping", () => {
    const report = (config: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
      id: "wdg_1",
      kind: "report",
      title: "Leads",
      w: 6,
      config,
      ...over,
    });

    it("keeps each widget on its tab, a copy keeps the tabs, and a removed tab's widgets go to the first", async () => {
      const tabs = [
        { id: "tab_1", name: "Pipeline" },
        { id: "tab_2", name: "Leads" },
      ];
      const note = { id: "wdg_1", kind: "text", title: "Note", w: 4, config: { text: "Hi" } };
      const { id } = await create(rena, {
        name: "Tabbed",
        tabs,
        // A tab the dashboard does not have is the first: stored without it.
        widgets: [note, { ...note, id: "wdg_2", tab: "tab_2" }, { ...note, id: "wdg_3", tab: "tab_9" }],
      });
      const read = await service.getDashboard(db, id, rena);
      expect(read.tabs).toEqual(tabs);
      expect(read.widgets.map((w) => w.tab)).toEqual([undefined, "tab_2", undefined]);
      expect(read.widgets.map((w) => spec.tabOf(read.tabs, w.tab))).toEqual(["tab_1", "tab_2", "tab_1"]);

      const copy = await create(bo, { copyOf: id }).catch(() => null);
      expect(copy).toBeNull(); // private to Rena
      const own = await create(rena, { copyOf: id });
      expect((await service.getDashboard(db, own.id, rena)).tabs).toEqual(tabs);

      expect(await refusal(update(rena, id, { version: 1, tabs: [{ id: "tab_1", name: "" }] }))).toBe("tabs.0.name: give the tab a name");
      // Only the tabs sent: the stored widgets that named the removed one are moved with them.
      expect(await update(rena, id, { version: 1, tabs: [{ id: "tab_2", name: "Leads, renamed" }] })).toEqual({ version: 2 });
      const after = await service.getDashboard(db, id, rena);
      expect(after.tabs).toEqual([{ id: "tab_2", name: "Leads, renamed" }]);
      expect(after.widgets.map((w) => w.tab)).toEqual([undefined, "tab_2", undefined]);
      expect(await update(rena, id, { version: 2, tabs: [] })).toEqual({ version: 3 });
      expect((await service.getDashboard(db, id, rena)).widgets.every((w) => w.tab === undefined)).toBe(true);
    });

    it("shares a pie out by lead source and splits each source by status, on real rows", async () => {
      const [, , , linkedin] = made.leads;
      await db.update(schema.leads).set({ status: "contacted" }).where(inArray(schema.leads.id, [made.leads[0]!, linkedin!]));
      const pie = await run(report({ query: { object: "lead", groupBy: { field: "leadSource" } }, viz: "pie" }), { owner: "me" }).out;
      expect(pie).toMatchObject({
        kind: "report",
        viz: "pie",
        result: { kind: "groups", rows: [{ key: "referral", value: 6 }, { key: "linkedin", value: 1 }] },
      });

      const split = await run(
        report({ query: { object: "lead", groupBy: { field: "leadSource" }, splitBy: { field: "status" } }, viz: "table" }),
        { owner: "me" },
      ).out;
      expect(split).toMatchObject({
        result: {
          splits: [{ key: "new" }, { key: "contacted" }],
          rows: [
            { key: "referral", value: 6, parts: [{ value: 5 }, { value: 1 }] },
            { key: "linkedin", value: 1, parts: [{ value: 0 }, { value: 1 }] },
          ],
        },
      });
      // Past the groups' limit the rest fold into Other, its parts too.
      const folded = await run(
        report({ query: { object: "lead", groupBy: { field: "leadSource" }, splitBy: { field: "status" }, limit: 1 }, viz: "table" }),
        { owner: "me" },
      ).out;
      expect(folded).toMatchObject({ result: { other: { value: 1, parts: [{ value: 0 }, { value: 1 }] } } });
      expect(await run(report({ query: { object: "lead", splitBy: { field: "status" } }, viz: "table" }), {}).out).toMatchObject({
        kind: "error",
        error: "splitBy: a second grouping splits groups: group by a field (not a date) first.",
      });
    });

    it("lists a list widget's records as the records page does: newest first or by a field, each linking to its record", async () => {
      const newest = await run(report({ query: { object: "lead", limit: 3 }, viz: "list" }), { owner: "me" }).out;
      expect(newest).toMatchObject({ kind: "list", records: { total: 7 } });
      const rows = (newest as { records: { rows: Array<{ label: string; href: string; value?: string }> } }).records.rows;
      expect(rows.map((r) => r.label)).toEqual(["Lead 6 Board", "Lead 3 Board", "Lead 4 Board"]);
      expect(rows[0]!.href).toBe(`/leads/${made.leads[5]}`);
      expect(rows[0]!.value).toBeUndefined();

      // Ordered by the date it was added, shown on the business clock: 20:30 UTC is in Dubai.
      const byDate = await run(report({ query: { object: "lead", limit: 2 }, viz: "list", orderBy: "createdAt" }), { owner: "me" }).out;
      expect((byDate as { records: { rows: Array<{ value?: string }> } }).records.rows.map((r) => r.value)).toEqual(["1 Oct 2026", "30 Sep 2026"]);
      expect(await run(report({ query: { object: "lead" }, viz: "list", orderBy: "leadSource" }), {}).out).toMatchObject({
        kind: "error",
        error: "records.orderBy: Lead source (leadSource) is not a date or a number; order by one of those.",
      });
    });
  });
});
