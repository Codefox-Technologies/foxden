import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { PERIOD_PRESETS } from "@/modules/reporting/report-query";

/**
 * Dashboards over MCP: the five things a person does with one on the page,
 * for every key and as its owner (Bastian's PRD, section 6). Bound in
 * `runtime.ts` to the key's owner, whose role decides what they may publish;
 * faked in the tests. Each answer is plain data the binding has already shaped.
 */
export interface DashboardsLayer {
  listDashboards(): Promise<unknown>;
  listDashboardTemplates(): Promise<unknown>;
  getDashboard(input: {
    dashboardId: string;
    withData?: boolean;
    widgetIds?: string[];
    filters?: Record<string, unknown>;
  }): Promise<unknown>;
  createDashboard(input: {
    name?: string;
    visibility?: string;
    template?: string;
    copyOf?: string;
    asTemplate?: boolean;
    filters?: Record<string, unknown>;
    tabs?: Array<Record<string, unknown>>;
    widgets?: Array<Record<string, unknown>>;
  }): Promise<unknown>;
  updateDashboard(input: {
    dashboardId: string;
    version: number;
    name?: string;
    visibility?: string;
    filters?: Record<string, unknown>;
    tabs?: Array<Record<string, unknown>>;
    widgets?: Array<Record<string, unknown>>;
  }): Promise<unknown>;
  deleteDashboard(input: { dashboardId: string }): Promise<unknown>;
  setDefaultDashboard(input: { dashboardId: string; scope: "me" | "everyone" }): Promise<unknown>;
  getOverviewLayout(): Promise<unknown>;
  setOverviewLayout(input: {
    order?: string[];
    off?: string[];
    widgets?: Array<Record<string, unknown>>;
    cards?: Record<string, Record<string, unknown>>;
    reset?: boolean;
    scope?: "me" | "everyone";
  }): Promise<unknown>;
  getSidebarLayout(): Promise<unknown>;
  setSidebarLayout(input: { order?: string[]; off?: string[]; reset?: boolean; teamOff?: string[] }): Promise<unknown>;
  /** A record page's layout, yours or the team's (Corwin): what its Edit layout saves. */
  /** Each record page's layout as you read it, and whether it is your own: describe_configuration's recordLayout. */
  recordLayouts?(): Promise<unknown>;
  setRecordLayout(input: { object: string; scope?: "me" | "team"; order?: string[]; off?: string[]; tabs?: Record<string, string>; reset?: boolean }): Promise<unknown>;
}

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

const dashboardId = z.string().min(1).max(64).describe("The dashboard's id (dsh_…), from list_dashboards");
const filters = z
  .record(z.unknown())
  .describe(
    "{range?, from?, to?, owner?, leadSource?, country?, campaign?, industry?, compare?, pipeline?, currency?}: range is one of " +
      `${PERIOD_PRESETS.join(", ")} (this_month is the default), or custom with from and to (YYYY-MM-DD, ` +
      "both days counted); owner anyone, me, a user id, or a list of me and user ids (a few reps together); leadSource " +
      "one value of the lead source list or a list of them; country a list of ISO country codes (or unknown), any of them; " +
      "campaign a calls' dialer campaign; industry a Vertical value; " +
      "compare true to show each single number against the period before. Each applies to every widget whose records " +
      "have it; one that cannot take it says so in its hints",
  );
const widgets = z
  .array(z.record(z.unknown()))
  .max(24)
  .describe(
    "The whole widget list in the order drawn, at most 24: {id?, kind, title, w, tab?, config}. kind report: config " +
      "{query (run_report's), viz number|funnel|bar|pie|column|line|table|list, ownPeriod?, orderBy?}: number takes no " +
      "groupBy; bar, funnel and pie group by a field (not a date bucket), a pie counting or summing; line groups by a " +
      "date with a bucket; columns need a groupBy; a query with splitBy (a second grouping) is drawn as column " +
      "(stacked) or table; list shows the records themselves, linking to each, newest first or by orderBy (a date or " +
      "number field, latest or highest first, each row then showing it), query.limit of them (default 10), no " +
      "groupBy. kind builtin: config " +
      "{builtin, params?: {pipeline?, targetPeriod?, limit?}}, a Sales cycle builtin's params also viz (one its catalog " +
      "entry lists), number (one of its numbers, for viz number or line), range (a period of its own, one of " +
      `${PERIOD_PRESETS.join(", ")}) and, for a Funnel one` +
      ", startStep (its group: the companies whose first such main step falls in the " +
      "period, one of its catalog entry's startSteps; outreach_attempted unless named, discovery_booked for " +
      "booked_to_sat); kind text: config {text}. w is 3, 4 (small), " +
      "6 (medium), 8 (large) or 12 (full width). tab is the id of the tab it sits on; none, or a tab the dashboard " +
      "does not have, is the first tab. Send a stored widget (or an unparsed one's raw) back unchanged to keep it; a widget " +
      "without an id is given one",
  );
const tabs = z
  .array(z.record(z.unknown()))
  .max(12)
  .describe(
    "The dashboard's tabs in order, at most 12: {id, name} (id tab_ and a number, name up to 40 characters). [] is no " +
      "tabs, one page. A tab left out takes its widgets to the first tab",
  );

export function registerDashboardTools(server: McpServer, layer: DashboardsLayer): void {
  server.registerTool(
    "list_dashboards",
    {
      title: "List dashboards",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the dashboards you can see: your own, the ones published for everyone (org), and as a manager " +
        "the ones published for managers (visibility `admins`). Each has id, name, visibility, owner, whether it is yours, and " +
        "isMyDefault / isOrgDefault (what /dashboard opens for you, and for everyone without their own). " +
        "`catalog` says what a dashboard can hold: the templates create_dashboard starts from, the builtins " +
        "(today's dashboard panels; the AI ones only while AI is on) with the filters each follows, the " +
        "ready-made report widgets (presets, each a widget config to send as it is), the viz kinds and sizes, " +
        "and the period ranges. The Sales cycle builtins (group sales_cycle: sales_funnel, route_steps, ways_out, " +
        "booked_to_sat, meeting_activity, meetings_now) read the sales_funnel and meeting_stats numbers and say their " +
        "kind (funnel, in_the_period or now), the viz they can be drawn as, their numbers and, for a Funnel one, the " +
        "startSteps its group can start at. connect_rate is the connect rate (off the Overview, a " +
        "reporting tool): outreach calls answered, a conversation as call_activity counts one, over the outreach calls " +
        "made, for the dashboard's dates and rep, Reports' Calls tab's figure. The Sales cycle dashboard is not a " +
        "row but the template sales_cycle, which get_dashboard reads as dashboardId sales_cycle; /dashboard opens it " +
        "for anyone without a default while it is everyone's (list_settings default_dashboard). The built-in Sales " +
        "overview (/dashboard?view=overview), what /dashboard opens with no default at all, is not a row either: it " +
        "is the template sales_overview. isTemplate marks a dashboard saved as a template (list_dashboard_templates).",
      inputSchema: {},
    },
    async () => json(await layer.listDashboards()),
  );

  server.registerTool(
    "list_dashboard_templates",
    {
      title: "List dashboard templates",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List what a new dashboard can start from, as New dashboard's Start from offers it: `shipped`, the templates " +
        "Fennec ships (create_dashboard with template: key), and `team`, the dashboards saved as templates that you can " +
        "see (Save as template on a dashboard, or create_dashboard with asTemplate), each started from with " +
        "create_dashboard copyOf: id. A team template's visibility says who else sees it.",
      inputSchema: {},
    },
    async () => json(await layer.listDashboardTemplates()),
  );

  server.registerTool(
    "get_dashboard",
    {
      title: "Get a dashboard",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read one dashboard: name, visibility, owner, version (update_dashboard needs it), saved filters, tabs " +
        "([{id, name}], empty for one page; each widget's tab says which it sits on, the first when it names none) and " +
        "widgets in order. A widget that no longer parses comes back as {kind: unparsed, raw, error}; send its " +
        "raw back unchanged to keep it. withData runs the widgets as the page does, with the saved filters or " +
        "`filters` in their place, and adds `data` to each: a report's result (and `previous` when the " +
        "dashboard compares a single number; with splitBy, each row's parts follow the result's splits), a list " +
        "widget's {kind: list, records: {total, rows: [{id, label, href, value?}]}}, a builtin's figures, {kind: unavailable, reason} for something " +
        "this instance does not have (never a zero), or {error}. All of them share a 20 second deadline; a " +
        "widget that misses it answers {error: \"timeout\"}. widgetIds limits the call to some widgets. Each " +
        "widget's `hints` say which filters it ignores: own_period, live, team_wide (not filtered by rep), all_sources, " +
        "all_countries, all_campaigns, all_industries, all_pipelines. A Sales cycle " +
        "builtin's data is {kind, viz, number, period, startStep?, compare?, notCompared?, rows: [{key, value, drill, " +
        "conversion?, share?, of?, previous?}], points?}: drill is the key sales_funnel (with the same startStep) or " +
        "meeting_stats lists its rows by; notCompared says the dashboard compares but this widget is not counted for " +
        "the period before (route steps, ways out and Now numbers). connect_rate's data is {calls: {made, connected, " +
        "connectRate (0 to 1, null with no calls), ...}, previous?} as call_activity's outreach, previous the period " +
        "before when the dashboard compares, both in the dashboard's countries. pipeline_coverage returns {value: null, coverage, period}: " +
        "coverage per target currency this quarter (empty: no target set). A widget stored as one of the retired builtins total_dials, emails_sent, " +
        "opportunities_created, new_pipeline, total_open_pipeline, closing_this_quarter, net_new_leads, prospects_contacted, meetings_booked or " +
        "meetings_held comes back as the report " +
        "widget of the preset with that key, which counts the same. dashboardId " +
        "sales_cycle reads the Sales cycle dashboard Fennec ships.",
      inputSchema: {
        dashboardId,
        withData: z.boolean().optional().describe("Also run the widgets and return their numbers"),
        widgetIds: z.array(z.string().max(64)).max(24).optional().describe("Only these widgets (wdg_…, from the dashboard's widgets)"),
        filters: filters.optional(),
      },
    },
    async (args) => json(await layer.getDashboard(args)),
  );

  server.registerTool(
    "create_dashboard",
    {
      title: "Create a dashboard",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Create a dashboard you own (a report on the Reports page is one): blank (name required, optional widgets), from a template (`template`, " +
        "named after it unless `name` is sent), or as a copy of one you can see (`copyOf`, named \"Copy of …\"). " +
        "It is private unless `visibility` says `admins` (managers only) or `org`, which only a manager may publish. A template's " +
        "widgets this instance cannot show (calls where there are none, AI panels with AI off) are left out " +
        "and named in `dropped`. A copy keeps the tabs. A team's own dashboard (a weekly standup) is a dashboard published for the org that others copy. " +
        "asTemplate makes it one of the team's templates, as Save as template on a dashboard does: with copyOf it keeps the source's name; " +
        "list_dashboard_templates lists it, and New dashboard's Start from offers it to everyone it is visible to. Returns {id, dropped}.",
      inputSchema: {
        name: z.string().max(80).optional().describe("1 to 80 characters"),
        visibility: z.string().max(10).optional().describe("private (the default), admins (managers only) or org; only managers publish"),
        template: z.string().max(40).optional().describe("A template key from list_dashboards' catalog"),
        copyOf: z.string().max(64).optional().describe("A dashboard id (dsh_…) to copy"),
        asTemplate: z.boolean().optional().describe("Save it as a template the team starts dashboards from"),
        filters: filters.optional(),
        tabs: tabs.optional(),
        widgets: widgets.optional(),
      },
    },
    async (args) => json(await layer.createDashboard(args)),
  );

  server.registerTool(
    "update_dashboard",
    {
      title: "Update a dashboard",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Change a dashboard you own: its name, who sees it, its saved filters, its tabs (add, rename or remove by " +
        "sending the list as it should be; a removed tab's widgets go to the first), or its whole widget list " +
        "(add, remove, reorder, resize and move to a tab by sending the list as it should be). `version` is the one " +
        "get_dashboard returned: a change over a newer version is refused, so reread and try again. Only " +
        "managers publish (visibility `admins` or `org`); anyone may make their own dashboard private. Someone " +
        "else's dashboard cannot be changed: copy it with create_dashboard. Returns the new version.",
      inputSchema: {
        dashboardId,
        version: z.number().int().min(1).describe("The version this change is made against, from get_dashboard"),
        name: z.string().max(80).optional(),
        visibility: z.string().max(10).optional().describe("private, admins (managers only) or org"),
        filters: filters.optional(),
        tabs: tabs.optional(),
        widgets: widgets.optional(),
      },
    },
    async (args) => json(await layer.updateDashboard(args)),
  );

  server.registerTool(
    "delete_dashboard",
    {
      title: "Delete a dashboard",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      description:
        "Delete a dashboard: your own, or as a manager one that was published. The audit trail keeps the whole " +
        "dashboard. The built-in Sales overview and the Sales cycle dashboard cannot be deleted; they are not rows.",
      inputSchema: { dashboardId },
    },
    async (args) => json(await layer.deleteDashboard(args)),
  );

  server.registerTool(
    "set_default_dashboard",
    {
      title: "Set the default dashboard",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Set the dashboard /dashboard opens. scope me (the default): for you, any dashboard you can see. " +
        "scope everyone: for everyone who has not chosen their own; managers only, and only a dashboard " +
        "published for everyone (org), or sales_cycle for the Sales cycle dashboard. dashboardId \"overview\" clears " +
        "the choice: with scope me, /dashboard then opens everyone's default if one is set, else the built-in Sales " +
        "overview; with scope everyone, everyone without their own default gets the built-in. /dashboard opens your own " +
        "default while you can see it, then everyone's while you can see it, then the built-in Sales overview " +
        "(/dashboard?view=overview). Returns {scope, dashboardId}: what /dashboard now opens, for you (scope me) or for " +
        "everyone without their own (\"sales_cycle\" for the Sales cycle dashboard, \"overview\" for the built-in).",
      inputSchema: {
        dashboardId: z.string().min(1).max(64).describe("A dashboard id (dsh_…) from list_dashboards, or \"overview\" to clear the choice"),
        scope: z.enum(["me", "everyone"]).optional().describe("me (the default) or everyone (managers only)"),
      },
    },
    async ({ dashboardId, scope }) => json(await layer.setDefaultDashboard({ dashboardId, scope: scope ?? "me" })),
  );

  // The Overview is each person's own dashboard (Anselm): the same layout its Customise menu edits.
  server.registerTool(
    "get_overview_layout",
    {
      title: "Read your Overview layout",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Read the Overview (/) as you see it: layout {order, off, widgets, cards}, the places in the order drawn, the cards " +
        "switched off, the dashboard widgets you put on it (wdg_ ids in order) and how each of the Overview's own cards " +
        "is set (its Configure panel: title, range, parts, hidden, limit); own, whether it is your own (false: " +
        "you see the team's starting layout); team, that starting layout; cards, every card with its key, name, " +
        "what it shows, part (To date or In these dates) and within (the widget it sits in, which it moves with); and " +
        "cardOptions, what each widget can be set to: title (its heading, when it has one), range (true: it can keep " +
        "today, week or month instead of the page's dates), parts (each part's id and name, card when the part is a " +
        "card switched off with off, group when its parts are ordered in groups) and limit. The numbers themselves are " +
        "sales_overview's; a widget's are run_report's, on the Overview's dates.",
      inputSchema: {},
    },
    async () => json(await layer.getOverviewLayout()),
  );

  server.registerTool(
    "set_overview_layout",
    {
      title: "Change your Overview layout",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change the Overview's layout. scope me (the default): your own, which only you see; order and off each " +
        "replace that half of what you see now, and reset true goes back to the team's starting layout. scope " +
        "everyone: the team's starting layout, managers only, what everyone sees until they change their own (the " +
        "settings overview_cards_order and overview_cards_off). order lists widgets (cards with no within) by key, " +
        "and any left out follow in their usual place; off lists any cards to switch off, a widget taking the cards " +
        "inside it, and (scope me) your widgets' wdg_ ids to hide while keeping them, as they are set. widgets (scope me) is your whole list of dashboard widgets on the Overview, the same widgets a " +
        "dashboard holds (list_dashboards gives the builtins and ready-made presets); order names them by id. To swap " +
        "a card for a widget, switch the card off and put the widget's id where the card was. cards (either scope) is " +
        "how each of the Overview's own widgets is set, the whole map replacing the one before: {key: {title?, range?, " +
        "parts?, hidden?, limit?}}, only what get_overview_layout's cardOptions gives that card (a part that is a card " +
        "is shown or hidden with off); for everyone it is the setting overview_cards_config. Keys come from " +
        "get_overview_layout. Returns what get_overview_layout would.",
      inputSchema: {
        order: z.array(z.string().min(1).max(64)).max(40).optional().describe("Widget keys, and your widgets' wdg_ ids, in the order to draw them"),
        off: z.array(z.string().min(1).max(64)).max(40).optional().describe("Card keys to switch off, and (scope me) wdg_ ids of your widgets to hide but keep; [] shows every card"),
        widgets: z
          .array(z.record(z.unknown()))
          .max(24)
          .optional()
          .describe("Your dashboard widgets on the Overview, the whole list, as update_dashboard's widgets take them: {id?, kind, title, w, config}; one without an id is given one, [] removes them all"),
        cards: z
          .record(z.record(z.unknown()))
          .optional()
          .describe("How each of the Overview's own widgets is set, the whole map: {meetings: {range: \"this_week\", parts: [\"sat\", \"toSit\"], hidden: [\"notMarked\"]}}; {} sets none"),
        reset: z.boolean().optional().describe("scope me only: drop your own layout and see the team's again"),
        scope: z.enum(["me", "everyone"]).optional().describe("me (the default) or everyone (managers only)"),
      },
    },
    async (args) => json(await layer.setOverviewLayout(args)),
  );

  // Each person's own sidebar (Corwin): the same layout its Customise menu edits.
  server.registerTool(
    "get_sidebar_layout",
    {
      title: "Read your sidebar layout",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Read your own sidebar: layout {order, off}, the page keys in the order you put them and the pages you hid " +
        "from your sidebar (both empty: the usual sidebar); pages, every page's key and name; and workspaceOff, the " +
        "pages nobody sees on this workspace (hidden for the team, or a module switched off), which stay off whatever " +
        "your layout says.",
      inputSchema: {},
    },
    async () => json(await layer.getSidebarLayout()),
  );

  server.registerTool(
    "set_sidebar_layout",
    {
      title: "Change your sidebar layout",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Change your own sidebar, which only you see. order lists page keys in the order you want them; it applies " +
        "within each sidebar group (Overview and Tasks; Leads, Opportunities, Win-Back Hub; Companies, Contacts; " +
        "Partnership Leads, Partners; Reports, Sales performance; Acquisition, Sequences), which stay in place, and " +
        "a page left out keeps its usual place. off lists pages to hide from your sidebar; a hidden page still opens " +
        "from search and its address. Each replaces that half of what you keep now; reset true goes back to the " +
        "usual sidebar. teamOff, a manager's, replaces the pages nobody on the workspace sees (workspaceOff, the " +
        "pages_off setting), as a sidebar item's Hide for the team does; [] shows every page to the team again. Keys " +
        "come from get_sidebar_layout. Returns what get_sidebar_layout would.",
      inputSchema: {
        order: z.array(z.string().min(1).max(64)).max(40).optional().describe("Page keys in the order to show them"),
        off: z.array(z.string().min(1).max(64)).max(40).optional().describe("Page keys to hide from your sidebar; [] shows every page"),
        reset: z.boolean().optional().describe("Drop your own layout and see the usual sidebar again"),
        teamOff: z.array(z.string().min(1).max(64)).max(40).optional().describe("Managers: page keys nobody on the workspace sees; [] shows them all"),
      },
    },
    async (args) => json(await layer.setSidebarLayout(args)),
  );

  // A record page's Edit layout (Corwin): yours, or as an admin the team's.
  server.registerTool(
    "set_record_layout",
    {
      title: "Set a record page's layout",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Set the layout of a record page (object lead, contact, company or deal), as its Edit layout does: for you " +
        "(scope me, the default) or, as a manager, for everyone (scope team, the record_layout setting). order lists " +
        "card keys in the order you want them, each column taking its own (one left out keeps its place after them); " +
        "off the cards to switch off; tabs a side-column card's key to the tab it sits in (a blank name takes it out). " +
        "Each replaces that part of the layout you read now. reset true drops your own layout of that page, back to " +
        "the team's (scope me), or the team's, back to the page's own (scope team). The card holding the record's Edit " +
        "button stays on, and only side-column cards go in tabs. Card keys are in list_settings' record_layout. " +
        "describe_configuration reads yours under recordLayout. Returns the page's layout as you now read it.",
      inputSchema: {
        object: z.enum(["lead", "contact", "company", "deal"]).describe("The record page"),
        scope: z.enum(["me", "team"]).optional().describe("me (yours, the default) or team (everyone's, managers only)"),
        order: z.array(z.string().min(1).max(40)).max(40).optional().describe("Card keys in the order to show them"),
        off: z.array(z.string().min(1).max(40)).max(40).optional().describe("Card keys to switch off; [] shows them all"),
        tabs: z.record(z.string().min(1).max(40), z.string().max(24)).optional().describe("Side-column card key to its tab's name"),
        reset: z.boolean().optional().describe("Drop the layout at this scope"),
      },
    },
    async (args) => json(await layer.setRecordLayout(args)),
  );
}
