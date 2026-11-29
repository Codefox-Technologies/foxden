import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import type { DashboardsLayer } from "./dashboards";
import type { DataModelLayer } from "./data-model";
import type { LeadStagesLayer } from "./lead-stages";
import type { MilestoneStepsLayer } from "./milestone-steps";
import type { PaperKindsLayer } from "./paper-kinds";
import type { PicklistsLayer } from "./picklists";
import type { NotificationRulesLayer } from "./notification-rules";
import type { SavedViewsLayer } from "./saved-views";

/**
 * The instance's whole configuration in one read (Corwin: "every
 * configuration has an MCP way"). No new service: it calls the same layers the
 * single reads do (list_settings, list_fields, list_pipelines and the rest),
 * so the answer is exactly theirs, and the settings a switched-off module or a
 * missing integration hides stay hidden. `changeWith` names the write for each
 * part, so an agent that read it can set another instance up the same way.
 */
export interface ConfigurationSources {
  listSettings(): Promise<Array<{ key: string; value?: unknown }>>;
  describeInstance(): Promise<unknown>;
  listPipelines(): Promise<unknown>;
  listTargets(filters: Record<string, never>): Promise<unknown>;
  dataModel?: Pick<DataModelLayer, "listFields">;
  picklists?: Pick<PicklistsLayer, "listPicklists">;
  notificationRules?: Pick<NotificationRulesLayer, "listNotificationRules">;
  leadStages?: Pick<LeadStagesLayer, "listLeadStages">;
  milestoneSteps?: Pick<MilestoneStepsLayer, "listMilestoneSteps">;
  paperKinds?: Pick<PaperKindsLayer, "listPaperKinds">;
  savedViews?: Pick<SavedViewsLayer, "listSavedViews" | "listFavourites" | "listColumns">;
  dashboards?: Pick<DashboardsLayer, "listDashboards" | "getDashboard" | "getOverviewLayout" | "getSidebarLayout" | "recordLayouts">;
  /** The key owner's own alert switches, as set_my_alerts reads them. */
  myAlerts?(): Promise<unknown>;
  /** Admin only, as list_brands and list_automations are. */
  listBrands?(): Promise<unknown>;
  listAutomations?(): Promise<unknown>;
}

/** Each part of the answer, and the tools that change it. */
export const CHANGE_WITH = {
  instance: "the environment file on the box (DISABLED_MODULES and each integration's variables), then a restart",
  settings: "set_setting (managers): pages_off, record_layout, hidden_fields, required_fields, hidden_columns, lead_stage_labels, the nouns, the numbers a card states (expected_commission_pct, coverage_bands, connected_call_seconds, meeting_not_recorded_hours, rebook_overdue_days, task_reminder_minutes, deal_moved_days, deal_stuck_days, deal_warmth_bands, deal_warmth_score, deal_stage_age_shown_days, winback_due_days, winback_trend_months, closed_on_board_days, quote_numbering, quote_layout, engagement_bands, engagement_quiet_days, engagement_score, prediction_model, prediction_temperature, portal_closing_soon_days, portal_stalled_days, outreach_credit_days, meeting_length_minutes, win_rate_good_pct, document_view_windows, paper_stale_days, outbound_agent_post_formats), the business clock where the box does not set it (business_timezone, phone_region, business_week, business_hours, business_holidays, business_week_start) and the rest",
  fields: "create_custom_field, update_custom_field (managers); set_setting hidden_fields and required_fields for built-in fields",
  picklists: "set_picklist_option, merge_picklist_option (managers)",
  leadStages: "set_lead_stage (managers)",
  pipelines:
    "create_pipeline, rename_pipeline, duplicate_pipeline, archive_pipeline, add_stage, rename_stage, update_stage, move_stage, archive_stage, remove_stage, set_stage_probability, set_pipeline_pulse_handoff_stage (managers)",
  milestoneSteps: "set_milestone_step (managers)",
  paperKinds: "set_paper_kind (managers); set_setting paper_templates for a brand's templates (managers)",
  targets: "set_target, set_call_target (managers)",
  views: "save_view, delete_view, pin_view",
  dashboards: "create_dashboard, update_dashboard, delete_dashboard, set_default_dashboard",
  overview: "set_overview_layout (scope everyone: managers)",
  sidebar: "set_sidebar_layout; its teamOff (or set_setting pages_off) for everyone (managers)",
  recordLayout: "set_record_layout (scope team: managers)",
  favourites: "set_favourite",
  listColumns: "set_list_columns; set_setting hidden_columns for everyone (managers)",
  alerts: "set_my_alerts; set_setting new_lead_alert_sources, reply_task_sources and first_response_business_days for everyone (managers)",
  notificationRules: "set_notification_rule (managers); set_setting new_lead_alerts and partner_lead_alerts are its older names",
  brands: "update_brand (managers)",
  automations: "create_automation, update_automation, set_automation_enabled, delete_automation (managers)",
  documents:
    "set_setting confidential_documents_visible_to, client_documents_in, client_spaces_for and file_documents_in_library (managers); move_documents_to_library once client_documents_in is library (managers); set_picklist_option on the document kinds and the decision topics, with role for a decision topic (managers)",
} as const;

/** The settings that are the documents module's; hidden, with the module, when it is off. */
const DOCUMENTS_SETTING = "confidential_documents_visible_to";
const value = (settings: Array<{ key: string; value?: unknown }> | undefined, key: string) => settings?.find((row) => row.key === key)?.value;

/**
 * The documents module's configuration (the client record): who
 * sees confidential documents, the kinds a document can be (the profile is
 * the system one) and the topics a decision can be about (a cumulative role
 * keeps every decision standing). Read from the same settings and option
 * lists as the rest of the answer; absent where the module is off.
 */
function documentsPart(settings: Array<{ key: string; value?: unknown }> | undefined, picklists: unknown) {
  const visibleTo = settings?.find((row) => row.key === DOCUMENTS_SETTING);
  if (!visibleTo) return undefined;
  const lists = Array.isArray(picklists) ? (picklists as Array<{ list?: string; options?: unknown[] }>) : [];
  const options = (list: string) => lists.find((p) => p.list === list)?.options ?? [];
  return {
    confidentialDocumentsVisibleTo: visibleTo.value,
    // Phase 2: where client documents live, and which companies get a client space in Library.
    clientDocumentsIn: value(settings, "client_documents_in"),
    clientSpacesFor: value(settings, "client_spaces_for"),
    // A copy of each new version filed in Library while documents live here.
    fileDocumentsInLibrary: value(settings, "file_documents_in_library"),
    documentKinds: options("document_kind"),
    decisionTopics: options("decision_topic"),
  };
}

export function registerConfigurationTools(
  server: McpServer,
  sources: ConfigurationSources,
  hiddenSettings: ReadonlySet<string>,
  json: (value: unknown) => { content: { type: "text"; text: string }[] },
): void {
  server.registerTool(
    "describe_configuration",
    {
      title: "Describe this instance's configuration",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Describe how this instance is set up, in one call: instance (modules and integrations, as describe_instance), " +
        "settings (as list_settings), fields (every record type's fields, built-in and a manager's own, hidden and required, " +
        "as list_fields), picklists (with the call outcome, disqualify reason and lost reason lists, and the document kind and decision topic lists where the documents module is on), leadStages (as list_lead_stages), pipelines and their stages (each with its role), milestoneSteps (each pipeline's, as list_milestone_steps), paperKinds (each pipeline's, as list_paper_kinds), targets, views (the saved views you can see, pinned or " +
        "not), dashboards (each you can see with its tabs, widgets, sizes and filters, and which opens by default for you " +
        "and for everyone), overview (yours and the team's, each card as its Configure panel sets it), sidebar (yours, and the pages off for everyone), favourites, " +
        "listColumns (your own columns per list), recordLayout (each record page's layout as you read it, own true where it is yours), alerts (your own new-lead alerts, as set_my_alerts), notificationRules (who is told what, as list_notification_rules), documents (who sees " +
        "confidential documents, where client documents live and which companies get a client space in Vulpes, the document kinds and the decision topics, where the documents module is on) and, for a " +
        "manager, brands and automations. changeWith names the tools " +
        "that change each part, so the answer can be read as data and applied to another instance part by part. A part " +
        "this key cannot read is left out. A manager can take the whole setup as one file with export_configuration and " +
        "apply one with apply_configuration.",
      inputSchema: {},
    },
    async () => {
      const s = sources;
      const listed = s.dashboards ? ((await s.dashboards.listDashboards()) as { dashboards?: Array<{ id: string }> }) : undefined;
      const [instance, settings, fields, picklists, leadStages, pipelines, milestoneSteps, paperKinds, targets, views, dashboards, overview, sidebar, favourites, listColumns, alerts, brands, automations, notificationRules, recordLayout] =
        await Promise.all([
          s.describeInstance(),
          s.listSettings().then((rows) => rows.filter((row) => !hiddenSettings.has(row.key))),
          s.dataModel?.listFields({}),
          s.picklists?.listPicklists({}),
          s.leadStages?.listLeadStages(),
          s.listPipelines(),
          s.milestoneSteps?.listMilestoneSteps({}),
          s.paperKinds?.listPaperKinds({}),
          s.listTargets({}),
          s.savedViews?.listSavedViews({}),
          listed?.dashboards
            ? Promise.all(
                listed.dashboards.map(async (row) => ({ ...row, ...((await s.dashboards!.getDashboard({ dashboardId: row.id })) as object) })),
              )
            : undefined,
          s.dashboards?.getOverviewLayout(),
          s.dashboards?.getSidebarLayout(),
          s.savedViews?.listFavourites(),
          s.savedViews?.listColumns(),
          s.myAlerts?.(),
          s.listBrands?.(),
          s.listAutomations?.(),
          s.notificationRules?.listNotificationRules(),
          s.dashboards?.recordLayouts?.(),
        ]);
      return json({
        instance,
        settings,
        fields,
        picklists,
        leadStages,
        pipelines,
        milestoneSteps,
        paperKinds,
        targets,
        views,
        dashboards,
        overview,
        sidebar,
        recordLayout,
        favourites,
        listColumns,
        alerts,
        notificationRules,
        documents: documentsPart(settings, picklists),
        brands,
        automations,
        changeWith: CHANGE_WITH,
      });
    },
  );
}

/**
 * A setup as one file (the configuration plan's Day 5, PLAT-09), as Settings,
 * Workspace downloads and applies it: admin only, registered only for an
 * admin's key and refused by the binding too. `modules/setup` holds the rules.
 */
export interface SetupLayer {
  exportConfiguration(): Promise<unknown>;
  applyConfiguration(input: { configuration: Record<string, unknown>; dryRun: boolean }): Promise<unknown>;
}

export function registerSetupTools(
  server: McpServer,
  layer: SetupLayer,
  json: (value: unknown) => { content: { type: "text"; text: string }[] },
): void {
  server.registerTool(
    "export_configuration",
    {
      title: "Export this instance's setup",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Export this instance's setup as one file (managers only), as Settings, Workspace's \"Download this setup\" does: " +
        "settings, brands, pipelines and their stages, the option lists (lead stages, call outcomes, reasons, document " +
        "kinds, decision topics, partnership-lead statuses, partner kinds, and each pipeline's milestone steps and agreement " +
        "kinds) with their roles, picklists, custom fields, notification rules and the team's dashboards and templates. " +
        "Every row is keyed by what never changes (a setting's key, a pipeline's and a stage's slug, an option's key, a " +
        "field's entity and key, a rule's event, a dashboard's name), never by id, so apply_configuration takes it on " +
        "another instance. It holds no users, keys, tokens, records, or a person's own views and layouts; a team view names the owner it filters by with their sign-in address and its pipeline by slug.",
      inputSchema: {},
    },
    async () => json(await layer.exportConfiguration()),
  );

  server.registerTool(
    "apply_configuration",
    {
      title: "Apply a setup",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description:
        "Apply a setup that export_configuration wrote (managers only), as Settings, Workspace's \"Apply a setup\" does. " +
        "Rows are matched by key: what this instance lacks is added, what differs is renamed, moved or changed, and what " +
        "the file marks archived (active false) is archived, never deleted; a row the file does not name is left as it " +
        "is. A lead stage holding leads, or a stage or pipeline with open opportunities, is kept and reported as kept. " +
        "dryRun (default true) only reports the changes: each with part, key and kind (added, renamed, archived, " +
        "restored, changed or kept), a summary per part, and warnings: a team view's filter naming a person (by " +
        "sign-in address), pipeline or record this instance does not have is dropped from that view and said there. " +
        "Send dryRun false with confirm to apply them, in one " +
        "transaction, audited. A file that is not a setup, or a value a setting refuses, changes nothing.",
      inputSchema: {
        configuration: z.record(z.string(), z.unknown()).describe("The setup, as export_configuration returns it"),
        dryRun: z.boolean().optional().describe("Default true: report what would change and change nothing"),
      },
    },
    async ({ configuration, dryRun }) => json(await layer.applyConfiguration({ configuration, dryRun: dryRun ?? true })),
  );
}
