import type { CrmReadLayer } from "../server";
import { CONNECTED_CALL_RULE, CUSTOM_FIELD_FILTER, DATE_RANGE_NOTE, dateRangeInput, jsonContent, periodDays, periodFrom, periodTo } from "../tool-kit";
import { withUntrustedNote } from "../untrusted";
import { contactSource } from "@/db/schema";
import { periodDate } from "@/modules/targets/service";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";

/** Companies, templates and the rest of the all-user reads. */
export function registerWorkspaceReads(server: McpServer, crm: CrmReadLayer, hiddenSettings: ReadonlySet<string>, hidden: ReadonlySet<string>): void {
  server.registerTool(
    "list_companies",
    {
      title: "List companies",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List companies with per-row contact + open-deal counts and aliases (the curated " +
        "names add_company_alias maps to each company, normalised). Filters: free-text " +
        "query, hasOpenDeals; sortable by name / contacts / openDeals / location / createdAt. " +
        "Returns a bare array, so page by walking `offset` up in steps of `limit` " +
        "until a page comes back shorter than `limit`." +
        DATE_RANGE_NOTE,
      inputSchema: {
        query: z.string().optional(),
        hasOpenDeals: z.boolean().optional(),
        fields: CUSTOM_FIELD_FILTER(),
        ...dateRangeInput("createdAt (the default)"),
        sort: z.enum(["name", "contacts", "openDeals", "location", "createdAt"]).optional(),
        dir: z.enum(["asc", "desc"]).optional(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Rows to skip: page with this rather than raising the cap"),
      },
    },
    async (args) => jsonContent(await crm.listCompanies(args)),
  );

  server.registerTool(
    "list_sites",
    {
      title: "List sites",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the places companies operate from (branches, depots, offices) each with " +
        "the contacts attached to it. A contact can be on more than one site. Filter " +
        "by companyId for one company's sites, or by a free-text query across site " +
        "name, address and region.",
      inputSchema: {
        companyId: z.string().optional().describe("Company id (cmp_…), from list_companies"),
        query: z.string().optional().describe("Free text over name, address and region"),
        limit: z.number().int().min(1).max(200).optional().describe("Default 200"),
        offset: z.number().int().min(0).optional().describe("Rows to skip, for the next page"),
      },
    },
    async (args) => jsonContent(await crm.listSites(args)),
  );

  server.registerTool(
    "list_products",
    {
      title: "List catalogue products",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the product catalogue, with the price each product carries on each price " +
        "list. A product may appear on several lists at different prices, or on none " +
        "at all. Withdrawn products are hidden unless includeInactive is set.",
      inputSchema: {
        query: z.string().optional().describe("Free text over name, code and description"),
        includeInactive: z.boolean().optional().describe("Include withdrawn products"),
        limit: z.number().int().min(1).max(500).optional().describe("Default 500"),
        offset: z.number().int().min(0).optional().describe("Rows to skip, for the next page"),
      },
    },
    async (args) => jsonContent(await crm.listProducts(args)),
  );

  server.registerTool(
    "list_price_lists",
    {
      title: "List price lists",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the price lists this instance keeps; each one a named set of prices in a " +
        "single currency, optionally tagged with the department it belongs to. Exactly " +
        "one list is the default, which is the one a new quote starts from.",
      inputSchema: {
        includeInactive: z.boolean().optional().describe("Include retired lists"),
      },
    },
    async (args) => jsonContent(await crm.listPriceLists(args)),
  );

  server.registerTool(
    "list_priced_products",
    {
      title: "List what one price list prices",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the products a given price list carries a price for, ready to put on a quote. " +
        "Only active products that are actually priced on the list come back; a line " +
        "with no price is not something a rep can quote.",
      inputSchema: {
        priceListId: z.string().describe("Price list id (pls_…), from list_price_lists"),
        query: z.string().optional().describe("Free text over name and code"),
        limit: z.number().int().min(1).max(500).optional().describe("Default 500"),
        offset: z.number().int().min(0).optional().describe("Rows to skip, for the next page"),
      },
    },
    async (args) => jsonContent(await crm.listPricedProducts(args)),
  );

  server.registerTool(
    "list_bundles",
    {
      title: "List bundles",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the named sets of products that expand into quote lines, each with its members " +
        "in the order the author put them. A bundle carries no price of its own; see " +
        "expand_bundle for what it costs against a given price list.",
      inputSchema: {
        query: z.string().optional().describe("Free text over name and description"),
        includeInactive: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional().describe("Default 200"),
        offset: z.number().int().min(0).optional().describe("Rows to skip, for the next page"),
      },
    },
    async (args) => jsonContent(await crm.listBundles(args)),
  );

  server.registerTool(
    "expand_bundle",
    {
      title: "Expand a bundle into priced lines",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Turn a bundle into the lines a quote would carry, priced against one price " +
        "list. What comes back is a copy; nothing links a quote line back to the " +
        "bundle, so editing the bundle later cannot reprice a quote already sent. A " +
        "line the list has no price for comes back with unitPriceCentimes null rather " +
        "than being dropped.",
      inputSchema: {
        bundleId: z.string().describe("Bundle id (bnd_…), from list_bundles"),
        priceListId: z.string().describe("Price list to price the lines against (pls_…), from list_price_lists"),
      },
    },
    async (args) => jsonContent(await crm.expandBundle(args)),
  );

  server.registerTool(
    "list_quotes",
    {
      title: "List an opportunity's quotes",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List every quote on one opportunity, oldest first, each with its lines and what it " +
        "comes to. `totalCentimes` is net of discount and before tax; " +
        "`grandTotalCentimes` is what the customer pays. The history stays: superseded " +
        "quotes are still here. A row with a null quoteNo and no lines is a document " +
        "somebody uploaded rather than a quote built from the catalogue, and carries no " +
        "tax because nothing knows whether the typed figure already includes it.",
      inputSchema: {
        dealId: z.string().describe("Opportunity id (dl_…), from list_deals"),
        limit: z.number().int().min(1).max(100).optional().describe("Max quotes (default 50)"),
        offset: z.number().int().min(0).optional().describe("Quotes to skip, for the next page"),
      },
    },
    async (args) => jsonContent(await crm.listQuotes({ ...args, limit: args.limit ?? 50 })),
  );

  server.registerTool(
    "get_quote",
    {
      title: "Get one quote",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Get one quote with its lines, its per-line and overall discounts, and what it comes " +
        "to: subtotal, discount, net (`totalCentimes`), tax at the rate the quote was " +
        "stamped with (`taxes` splits it by rate where a line carries its own `taxPct`), " +
        "and `grandTotalCentimes`. Every line carries the description and " +
        "price it was given when it was added, not today's catalogue price, and the tax " +
        "rate is the one in force when the quote was created, not today's setting.",
      inputSchema: { quoteId: z.string().describe("Quote id (qte_…), from list_quotes") },
    },
    async (args) => jsonContent(await crm.getQuote(args)),
  );

  server.registerTool(
    "list_duplicate_companies",
    {
      title: "List duplicate companies",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the companies that share a normalized matching key; the dedup layer already " +
        "treats them as one company but they are separate rows. Each member comes " +
        "back with its attached contact / lead / deal / partner counts, which is " +
        "how you tell which row the work actually hangs off. Feed a group to " +
        "merge_companies. Pages by group: walk `offset` up in steps of `limit` until a " +
        "page comes back shorter than `limit`.",
      inputSchema: {
        limit: z.number().int().min(1).max(200).optional().describe("Max groups (default 50)"),
        offset: z.number().int().min(0).optional().describe("Groups to skip, for the next page"),
      },
    },
    async (args) => jsonContent(await crm.listDuplicateCompanies({ ...args, limit: args.limit ?? 50 })),
  );

  server.registerTool(
    "list_sequences",
    {
      title: "List sequences",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the email sequences: id, brand, name, slug (what an automation's enroll_in_sequence " +
        "names), description, whether active, and each step in sending order (template slug and the " +
        "business days it waits). update_sequence takes the id.",
      inputSchema: {},
    },
    async () => jsonContent(await crm.listSequences()),
  );

  server.registerTool(
    "list_templates",
    {
      title: "List email templates",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List email templates (English): id, brand, slug, name, subject, whether active. " +
        "The HTML body is left out unless includeBody; it is most of a template's size. " +
        "Filters: brandId, activeOnly.",
      inputSchema: {
        brandId: z.string().optional().describe("Brand id (brd_…), from list_pipelines or list_brands"),
        activeOnly: z.boolean().optional(),
        includeBody: z.boolean().optional().describe("Also return each template's bodyHtml (default false)"),
      },
    },
    async ({ includeBody, ...args }) => {
      const rows = await crm.listTemplates(args);
      if (includeBody || !Array.isArray(rows)) return jsonContent(rows);
      return jsonContent(
        rows.map((row) => {
          if (typeof row !== "object" || row === null) return row;
          const { bodyHtml: _bodyHtml, ...rest } = row as Record<string, unknown>;
          return rest;
        }),
      );
    },
  );

  server.registerTool(
    "list_settings",
    {
      title: "List workspace settings",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Show how this instance is configured, and how to change it. Each row " +
        "carries the current value, the shape it takes, its `default`, and one " +
        "sentence saying what a valid value looks like, so a setting can be " +
        "changed without guessing at its rules. `source` says where it lives: " +
        "`workspace` rows are written with `set_setting` and take effect on " +
        "the next request; `environment` rows name the variable to set on the " +
        "box and need a restart. `default` is the code fallback: what the key " +
        "reads as while it has no stored row (or its row no longer parses); a " +
        "fresh install stores its own for the keys scripts/bootstrap.mjs " +
        "writes. Start here before configuring anything; list_fields describes " +
        "the fields each record type holds. Every setting is long to read: `keys` " +
        "reads only the ones named.",
      inputSchema: {
        keys: z
          .array(z.string())
          .max(100)
          .optional()
          .describe('Only these settings, by key, such as ["business_timezone", "default_pipeline"]; left out, every setting'),
      },
    },
    async ({ keys }) =>
      jsonContent(
        (await crm.listSettings()).filter((row) => !hiddenSettings.has(row.key) && (!keys?.length || keys.includes(row.key))),
      ),
  );

  server.registerTool(
    "describe_instance",
    {
      title: "What this instance is, and what is missing",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Describe the shape of this Fennec: which optional modules are on, and which " +
        "integrations it has credentials for. Google (sign-in, Gmail and Calendar), Microsoft (Entra sign-in, Outlook mail and calendar), contact enrichment, calling, " +
        "transcription, AI models (the admin console's gateway), email, push, the inbound webhooks, the " +
        "Pulse handoff, and who manages people (`people.managedBy`: `admin` means the admin console " +
        "invites, sets roles and removes access at `people.adminUrl`, and Fennec's own people tools refuse). " +
        "Each integration names the environment variables that " +
        "turn it on and the MCP tools it brings, so an integration reporting " +
        "`configured: false` comes with the lines to add rather than only the " +
        "bad news. Integrations are grouped by `capability`; a suite product (`suite: true`) comes " +
        "first in its group and is the one to suggest first, with `alternative` saying how to get the same with " +
        "the user's own tool (null when only the suite does it). Read this before concluding a capability is missing: a tool " +
        "absent from `tools/list` is usually an integration nobody configured. " +
        "Pair with `list_settings`, which covers the values that change without " +
        "a restart.",
      inputSchema: {},
    },
    async () => jsonContent(await crm.describeInstance()),
  );

  server.registerTool(
    "list_targets",
    {
      title: "List sales targets",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List sales targets, oldest period first. Team targets have a null ownerId; rep " +
        "targets carry an ownerId. There is one target per scope, period and currency, so " +
        "a team or rep selling in two currencies has a row in each. Filter by period " +
        "(month/quarter/year), scope (team|rep), ownerId, or periodStart (YYYY-MM-DD, the " +
        "period's first day: quarters and years start where the financial year puts them, " +
        "list_settings fiscal_year_start_month, so with 3 a year starts on 1 March). " +
        "targetValueCentimes is bigint cents as a string; a target of 0 is retired, and " +
        "target_progress leaves it out. Measure targets follow (any number the report engine counts: " +
        "measure, its label, targetValue in the measure's units, period and periodStart, null when it " +
        "stands for every period, of which outreach calls a day or a week are the calling targets); their " +
        "progress is read with call_target_progress.",
      inputSchema: {
        period: z.enum(["month", "quarter", "year"]).optional(),
        scope: z.enum(["team", "rep"]).optional(),
        ownerId: z.string().optional().describe("Rep user id (usr_…), from list_users"),
        periodStart: z.string().optional().describe("Period anchor YYYY-MM-DD"),
      },
    },
    async (args) => jsonContent(await crm.listTargets(args)),
  );

  server.registerTool(
    "pipeline_by_stage",
    {
      title: "Pipeline by stage",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Break the open pipeline down by stage: per non-terminal stage " +
        "the open deal count, open value and weighted value (value x fixed stage " +
        "probability). Also totalOpen (the total open pipeline) and totalWeighted " +
        "(the standard weighted pipeline). Every money figure is an array of " +
        "{currency, valueCentimes}: a deal is billed in one of this workspace's " +
        "currencies (`list_settings`) and two of them are never added together.",
      inputSchema: {
        pipelineSlug: z
          .string()
          .optional()
          .describe("Pipeline slug, from list_pipelines; omit for the default pipeline (default_pipeline setting)"),
        pipelineId: z.string().optional().describe("Or the pipeline's id (pip_…), from list_pipelines"),
      },
    },
    async ({ pipelineSlug, pipelineId }) => jsonContent(await crm.pipelineByStage(pipelineSlug ?? pipelineId)),
  );

  server.registerTool(
    "list_pipelines",
    {
      title: "List pipelines and their stages",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List every pipeline with its brand and all of its stages in board order: id, " +
        "slug, name, weight (probability, null = unweighted), whether it counts as won (isWon) " +
        "or lost (isLost; a pipeline may have several of each, and every report reads them all), " +
        "and whether it is the Pulse handoff stage. The ids are " +
        (hidden.has("set_pipeline_pulse_handoff_stage")
          ? "what rename_pipeline, rename_stage, add_stage and set_stage_probability take; "
          : "what rename_pipeline, rename_stage, add_stage, set_stage_probability and " +
            "set_pipeline_pulse_handoff_stage take; ") +
        "move_stage and remove_stage take the pipeline and the stage's slug. Each stage also has its " +
        "color (null wears the hue of its place) and rottingDays (days open before a deal in it is stuck; " +
        "null is 30) and role (what the stage is for, which rules read instead of its name; null for none), " +
        "which update_stage sets. Archived pipelines and stages are left out.",
      inputSchema: {},
    },
    async () => jsonContent(await crm.listPipelines()),
  );

  server.registerTool(
    "revenue_kpis",
    {
      title: "Revenue KPIs",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report closed-revenue KPIs over a look-back window: closed " +
        "revenue (won value by actual won date), won/lost counts, win rate %, and " +
        "average deal size. Money comes back per currency as {currency, " +
        "valueCentimes}: two currencies are never added together; the counts and the " +
        "win rate span both.",
      inputSchema: { periodDays },
    },
    async ({ periodDays: p }) => jsonContent(await crm.revenueKpis({ periodDays: p })),
  );

  server.registerTool(
    "top_of_funnel",
    {
      title: "Top-of-funnel report",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report the connected funnel: Calls Made → Connected → Meetings Booked → " +
        "Meetings Sat → Opportunities → Proposals → Closed Won. Calls Made and Connected " +
        "count outbound calls only. Proposals counts proposals SENT, on the day sent: a " +
        "quote or uploaded proposal whose status is sent, accepted or rejected, and a Corsac " +
        "closing agreement somebody sent. The period starts at midnight on the business clock: periodDays " +
        "back to now, or from/to (to inclusive). The two meeting steps count meetings, " +
        "each once however many people attend. The two meeting " +
        "steps and the won step carry this instance's own names for those stages, " +
        "and the two call steps are left out when it has no telephony and no call " +
        "was logged in either window. Each stage has its count, conversion from the " +
        "previous stage, conversion from the top (the first step with a count), and " +
        "the same stage in the preceding window of as many business days (with delta); " +
        "when that window starts before Fennec's first record, earlierData is false and " +
        "prevCount and countDelta are null: no earlier data, not a change. " +
        "overallConversion is null when nothing counted. Scope " +
        "to one rep with ownerId; omit for the whole team. Split the whole funnel " +
        "by lead source, intake channel or company vertical (each applied via the contact: " +
        "for a lead source, the people with a lead from it). " + CONNECTED_CALL_RULE,
      inputSchema: {
        periodDays,
        from: periodFrom,
        to: periodTo,
        ownerId: z.string().optional().describe("Scope to one rep (usr_…), from list_users"),
        source: z.enum(contactSource.enumValues).optional().describe("Intake channel cohort"),
        vertical: z.string().optional().describe("Company vertical cohort"),
        leadSource: z
          .string()
          .max(120)
          .optional()
          .describe(
            "Lead source cohort, matched however it was typed; the options are list_settings' lead_sources",
          ),
      },
    },
    async ({ periodDays: p, from, to, ownerId, source, vertical, leadSource }) =>
      jsonContent(await crm.topOfFunnel({ periodDays: p, from, to, ownerId, source, vertical, leadSource })),
  );

  server.registerTool(
    "forecast_by_month",
    {
      title: "Revenue forecast by month",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Forecast month by month against actuals: per month, open pipeline and " +
        "standard weighted forecast by EXPECTED close month, plus closed-won revenue " +
        "by ACTUAL won month (all bigint cents). One row per (month, currency); a " +
        "month with deals in two currencies returns two rows, never their sum. Defaults to " +
        "3 months back + 3 forward.",
      inputSchema: {
        monthsBack: z.number().int().min(0).max(36).optional().describe("Months back (default 3)"),
        monthsForward: z.number().int().min(0).max(36).optional().describe("Months forward (default 3)"),
      },
    },
    async (args) => jsonContent(await crm.forecastByMonth(args)),
  );

  server.registerTool(
    "target_progress",
    {
      title: "Sales target progress",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report target attainment for a period: teamByCurrency has every team " +
        "(null-owner) target, one per currency, and team is the headline among them; " +
        "the one in the workspace's default currency, else the first other currency by " +
        "code. reps has one row per rep target, so a rep with targets in two currencies " +
        "has two. Each row: target, closed revenue, attainment %, remaining, open " +
        "pipeline, and pipeline coverage %. Closed is won value in-period; open is " +
        "expected-close-in-period, both counted only in the target's own currency. A " +
        "target of 0 is retired and left out. periodStart is any day in the period " +
        "(YYYY-MM-DD); omit it for the period that contains today. Quarters and years " +
        "follow the financial year (list_settings fiscal_year_start_month; with 3 a year " +
        "runs March to February); months are calendar months.",
      inputSchema: {
        period: z.enum(["month", "quarter", "year"]),
        // A real date: anything else reached the date maths and came back as a
        // RangeError, or as a period nobody asked for. A year-month ("2026-10")
        // and an ISO timestamp were answered by year and month before the check
        // existed, so callers that send them still get that answer; set_target
        // shares periodDate and keeps it strict.
        periodStart: z
          .preprocess(
            (v) =>
              typeof v !== "string"
                ? v
                : /^\d{4}-\d{2}$/.test(v)
                  ? `${v}-01`
                  : /^\d{4}-\d{2}-\d{2}T/.test(v)
                    ? v.slice(0, 10)
                    : v,
            periodDate,
          )
          .optional()
          .describe("Any day in the period, YYYY-MM-DD; omit for the current period"),
      },
    },
    async (args) => jsonContent(await crm.targetProgress(args)),
  );

  server.registerTool(
    "get_deal_prediction",
    {
      title: "Get deal prediction",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Get the model's latest prediction for an opportunity: close " +
        "probability (0-100), predicted close date, risk level, confidence, top " +
        "positive + risk factors, recommended action, and provenance. Null if none " +
        "yet. Advisory only: the model never changes deal state.",
      inputSchema: { dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records") },
    },
    async ({ dealId }) => jsonContent(await crm.getDealPrediction(dealId)),
  );

  server.registerTool(
    "list_deal_predictions",
    {
      title: "List deal predictions",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the model's append-only prediction history for one opportunity, newest first " +
        "; so forecast accuracy and drift can be inspected over time.",
      inputSchema: {
        dealId: z.string().describe("Deal id (dl_…), from list_deals"),
        limit: z.number().int().min(1).max(100).optional().describe("Default 20"),
      },
    },
    async (args) => jsonContent(await crm.listDealPredictions(args)),
  );

  server.registerTool(
    "get_deal_signals",
    {
      title: "Get deal signals",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Get the exact feature vector the model scores for an opportunity; stage, age, " +
        "days in stage, warmth, proposal status, pipeline win rate, and the meeting " +
        "and call engagement signals (recency, counts, latest " +
        "meeting summary, last call outcome, open tasks). The 'why' behind a " +
        "prediction; makes no model call. Null if the deal is not open.",
      inputSchema: { dealId: z.string().describe("Deal id (dl_…), from list_deals or search_records") },
    },
    // Carries the latest meeting summary, written from what a customer said.
    async ({ dealId }) => withUntrustedNote(jsonContent(await crm.getDealSignals(dealId))),
  );

  server.registerTool(
    "get_call",
    {
      title: "Get call",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Get one call's full detail by id: its person (contactId) and via (which of their " +
        "numbers it reached: mobile, direct, hq or company), outcome, connected (a conversation, as call_activity counts one), talk time, and the AI " +
        "fields: our own notes + summary, the structured transcript signals " +
        "(sentiment, next step, objection, timeline, budget), the full transcript, " +
        "and the recording URL. Null if no call has that id.",
      inputSchema: {
        callId: z
          .string()
          .describe("Call id (call_… or ct_…), from list_recent_calls, missed_callers or a timeline row's callId"),
      },
    },
    async ({ callId }) => withUntrustedNote(jsonContent(await crm.getCall(callId))),
  );

  server.registerTool(
    "forecast_error",
    {
      title: "Forecast error",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Report forecast error: for each (month, currency) with a locked " +
        "snapshot, the forecast locked entering the month vs actual closed-won in " +
        "that same currency, plus the standard and the model's absolute % error " +
        "(standardAbsPctError, claudeAbsPctError). Empty " +
        "until the nightly forecast snapshot has accumulated history; snapshots " +
        "locked before the currency split are omitted. Months default to the last 6.",
      inputSchema: {
        fromMonth: z.string().optional().describe("YYYY-MM inclusive (default 6 months ago)"),
        toMonth: z.string().optional().describe("YYYY-MM inclusive (default this month)"),
      },
    },
    async (args) => jsonContent(await crm.forecastError(args)),
  );

  server.registerTool(
    "team_narrative",
    {
      title: "Team insights narrative",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Get the latest model-written team-insights summary: a 2-3 " +
        "sentence read on attainment likelihood and coverage gaps. " +
        "Generated nightly; null until the first run. Advisory.",
      inputSchema: {},
    },
    async () => jsonContent(await crm.teamNarrative()),
  );

  server.registerTool(
    "pipeline_forecast_comparison",
    {
      title: "Pipeline forecast comparison",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Compare open vs standard-weighted vs model-predicted pipeline side by side " +
        "(openValues, standardWeightedValues, claudePredictedValues). " +
        "Each total is an array of {currency, valueCentimes}; two currencies " +
        "are never added, so report them separately and never sum them. " +
        "predictionCoveragePct is the share of open DEALS (a count, not value) " +
        "that have a model prediction. All bigint cents.",
      inputSchema: {
        pipelineSlug: z
          .string()
          .optional()
          .describe("Pipeline slug, from list_pipelines; omit for the default pipeline (default_pipeline setting)"),
      },
    },
    async ({ pipelineSlug }) => jsonContent(await crm.pipelineForecastComparison(pipelineSlug)),
  );

  server.registerTool(
    "predicted_close_variance",
    {
      title: "Predicted close variance",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List open deals whose latest model-predicted close date differs materially " +
        "from the rep-entered expected close: |predicted − expected| >= " +
        "minDays, largest gap first. Positive varianceDays = the model sees it slipping.",
      inputSchema: {
        minDays: z.number().int().min(1).max(365).optional().describe("Threshold days (default 14)"),
        limit: z.number().int().min(1).max(200).optional().describe("Default 50"),
      },
    },
    async (args) => jsonContent(await crm.predictedCloseVariance(args)),
  );

  server.registerTool(
    "prediction_accuracy",
    {
      title: "Prediction accuracy",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Measure how well the model's predictions matched reality over a window: " +
        "scored deals, won/lost, average predicted probability on won vs lost deals, " +
        "and Brier score (0-1, lower is better). Built from outcomes backfilled at close.",
      inputSchema: { periodDays },
    },
    async ({ periodDays: p }) => jsonContent(await crm.predictionAccuracy({ periodDays: p })),
  );

  server.registerTool(
    "riskiest_deals",
    {
      title: "Riskiest deals",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the highest-risk open opportunities by the model's latest prediction: " +
        "High risk first, then lowest close probability, then largest " +
        "value within its own currency, with each deal's risk factors and " +
        "recommended action. Each row carries its `currency`; valueCentimes means " +
        "nothing without it and values in different currencies are not comparable.",
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional().describe("Default 10"),
      },
    },
    async (args) => jsonContent(await crm.riskiestDeals(args)),
  );

  server.registerTool(
    "list_lost_deals",
    {
      title: "List lost deals",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List closed-lost opportunities: the win-back list: title, value and currency, " +
        "lost reason, when it was lost, the suggested win-back date, company, contact, " +
        "owner and pipeline. Soonest win-back date first, undated last. Filter by " +
        "reason, owner, pipeline, how recently it was lost, dueNow for the ones whose " +
        "win-back date has arrived, winback for the Win-Back Hub's tabs (due: passed or within " +
        "14 days, planned: later, none: no date yet) or lostMonth for one month's losses. " +
        "A test record (set_test_record) is listed too, marked " +
        "testRecord: true; it is no loss in any report. Page with `offset` until a page " +
        "comes back shorter than `limit`.",
      inputSchema: {
        query: z.string().max(200).optional().describe("Free text over the title and company name"),
        ownerId: z.string().optional().describe("Owning user id (usr_…), from list_users"),
        reason: z.string().max(200).optional().describe("One exact lost reason, as the rows carry it"),
        pipelineSlug: z.string().optional().describe("Pipeline slug, from list_pipelines"),
        withinDays: z.number().int().min(1).max(3650).optional().describe("Lost within this many days"),
        dueNow: z.boolean().optional().describe("Only those whose suggested win-back date has arrived"),
        winback: z
          .enum(["due", "planned", "none"])
          .optional()
          .describe("due: win-back date passed or within 14 days; planned: further out; none: no date yet"),
        lostMonth: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
          .optional()
          .describe("Lost in this month, YYYY-MM, on the business calendar"),
        limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 50)"),
        offset: z.number().int().min(0).optional().describe("Rows to skip, for the next page"),
      },
    },
    async (args) => jsonContent(await crm.listLostDeals({ ...args, limit: args.limit ?? 50 })),
  );

  server.registerTool(
    "list_users",
    {
      title: "List users",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List everyone with a Fennec account: id, name, email, role (`admin`, a manager, or `member`), " +
        "seesTeam (a manager: a member a manager let see the team's numbers and records on Settings > People; " +
        "true for every manager) and whether the account is disabled. The ids are what every ownerId, " +
        "accountOwnerId, actorUserId and userId parameter takes.",
      inputSchema: {},
    },
    async () => jsonContent(await crm.listUsers()),
  );

  server.registerTool(
    "list_campaigns",
    {
      title: "List acquisition campaigns",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the acquisition campaigns, newest first: id, name, whether it is enabled or " +
        "a dry run, when it last and next runs, its last run's status, how many prospects " +
        "it has found, whether it is archived, its signal packs (what it scores a prospect " +
        "against), searchesNoJobPosts (true when its job posts source is on but no pack has searchesJobs, so its " +
        "runs find nothing; set_campaign_signal_packs turns it on for a pack) and acceptAs (what an accepted prospect " +
        "becomes: lead or deal). The ids are what " +
        "archive_campaign, delete_campaign and set_campaign_signal_packs take.",
      inputSchema: {},
    },
    async () => jsonContent(await crm.listCampaigns()),
  );
}
