import { SUITE_PRODUCTS, productName } from "./names";

/**
 * Which of the gateway's products one connection shows (review:
 * ~500-667 tools on a connection with no way to choose).
 *
 * A client picks on the connection URL, `POST /api/suite/mcp?apps=fennec,corsac`
 * or `?toolset=sales`; both together are the union. Nothing is chosen by default
 * and the default listing is exactly what it was, so a connected client never
 * notices this exists until it asks.
 *
 * The named sets are DATA, here and nowhere else: a set is a list of product
 * prefixes (the `<prefix>_` of a tool name), and a job-sized set also names the
 * tools it carries of a product. Editing a set is editing this table;
 * `toolsets.test.ts` holds every row to a real prefix, and `names.test.ts` holds
 * every named tool to a product's contract and every job-sized set to `TOOL_LIMIT`.
 *
 * `?readonly=true` keeps only the tools whose own `readOnlyHint` is true, alone
 * or on top of any of the above.
 *
 * A filter narrows what the gateway lists and routes. It grants nothing: the
 * person's access in each product is still decided by the product, from the
 * token it is handed, exactly as without a filter. The gateway's own `foxden_*`
 * tools are always present.
 */
export interface Toolset {
  title: string;
  /** One line a person reads when picking, and the model reads in `foxden_status`. */
  description: string;
  /** Product prefixes, as in `SUITE_PRODUCTS`. */
  prefixes: readonly string[];
  /** The tools of a product this set carries, by the product's own names. A product not named here comes whole. */
  only?: Readonly<Record<string, readonly string[]>>;
}

/**
 * The most tools a set may carry, the gateway's own included. OpenAI clients
 * reportedly reject more than 128 (community reports, not OpenAI's docs).
 */
export const TOOL_LIMIT = 128;

/** What every Fennec job needs to find its way around an instance. */
const FENNEC_LOOKUPS = "describe_instance list_settings list_fields list_picklists list_users list_pipelines list_lead_stages search_records";
const fennecTools = (names: string): string[] => `${FENNEC_LOOKUPS} ${names}`.trim().split(/\s+/);

export const TOOLSETS: Readonly<Record<string, Toolset>> = {
  sales: {
    title: "Sales",
    description: "The CRM, signatures, forms and meetings: Fennec, Corsac, Pampas, Arctic.",
    prefixes: ["fennec", "corsac", "pampas", "arctic"],
  },
  support: {
    title: "Support",
    description: "Conversations, calls and the knowledge pages behind them: Culpeo, Cape, Library.",
    prefixes: ["culpeo", "cape", "library"],
  },
  delivery: {
    title: "Delivery",
    description: "Work, plans and documents: Pulse, Library, Arctic.",
    prefixes: ["pulse", "library", "arctic"],
  },
  admin: {
    title: "Admin",
    description: "People, organisations, grants and keys: the Admin console.",
    prefixes: ["admin"],
  },
  "fennec-sales": {
    title: "Fennec: selling",
    description: "Work leads, contacts, companies, deals, tasks, calls, quotes and paper day to day, in Fennec.",
    prefixes: ["fennec"],
    only: { fennec: fennecTools(`
      my_week timeline get_activity list_activity list_favourites list_saved_views list_leads get_lead
      lead_stage_history list_lead_meetings list_stage_proposals create_lead create_lead_from_meeting update_lead
      assign_leads advance_lead_status advance_leads_status log_outreach qualify_lead disqualify_lead
      reopen_lead add_lead_meeting set_meeting_outcome remove_lead_meeting resolve_stage_proposal list_contacts
      get_contact find_contact_by_phone deals_for_contact lookup_by_linkedin create_contact update_contact
      archive_contact unarchive_contact list_companies get_company list_sites create_company update_company
      create_site update_site add_site_contact remove_site_contact capture_from_linkedin
      capture_company_from_linkedin enrich_contact enrich_company lusha_person_lookup prospect_search
      prospect_import list_deals get_deal get_deal_signals get_deal_prediction list_milestones
      mark_opportunity_milestone create_deal update_deal move_deal_stage move_deals_stage assign_deals
      add_deal_contact remove_deal_contact list_deal_paper prepare_deal_paper send_deal_paper set_deal_paper_subject
      list_tasks get_task create_task update_task complete_task reopen_task dismiss_task restore_task add_note
      list_meetings list_recent_calls get_call missed_callers start_call update_call update_activity
      send_rebook_email list_quotes get_quote list_products list_priced_products list_price_lists list_bundles
      expand_bundle create_quote update_quote add_quote_line update_quote_line remove_quote_line add_bundle_to_quote
      list_documents get_document download_document list_document_views add_document add_document_version
      update_document set_document_status mark_document_sent list_decisions record_decision list_templates
      list_sequences
    `) },
  },
  "fennec-reporting": {
    title: "Fennec: reporting",
    description: "Reports, forecasts, dashboards, saved views and layouts, in Fennec.",
    prefixes: ["fennec"],
    only: { fennec: fennecTools(`
      my_week run_report count_by_field column_totals sales_overview period_report sales_funnel leads_funnel
      leads_trend top_of_funnel funnel_for_pipeline pipeline_by_stage revenue_kpis forecast_by_month forecast_error
      pipeline_forecast_comparison predicted_close_variance prediction_accuracy list_deal_predictions
      get_deal_prediction recompute_deal_prediction riskiest_deals get_deal_signals list_lost_deals lead_decisions
      sales_cycle_times source_breakdown responsiveness call_activity call_target_progress meeting_stats
      outreach_activity outreach_to_pipeline team_narrative target_progress list_targets signature_to_kickoff
      automatic_stage_moves document_view_outcomes outbound_agent_posts list_leads list_contacts list_companies
      list_deals list_tasks list_meetings list_recent_calls list_quotes list_saved_views list_dashboards
      list_dashboard_templates get_dashboard create_dashboard update_dashboard delete_dashboard
      set_default_dashboard get_overview_layout set_overview_layout get_sidebar_layout set_sidebar_layout
      set_record_layout set_list_columns save_view delete_view pin_view set_favourite send_agent_feedback
      agent_reads
    `) },
  },
  "fennec-partners": {
    title: "Fennec: partners",
    description: "Partners, their leads, commissions, payouts and portal accounts, in Fennec.",
    prefixes: ["fennec"],
    only: { fennec: fennecTools(`
      list_partners get_partner get_partner_summary create_partner update_partner remove_partner_agreement_file
      import_partners list_partner_leads get_partner_lead create_partner_lead update_partner_lead
      advance_partner_lead_status convert_partner_lead disqualify_partner_lead import_partner_leads
      set_partner_attribution confirm_partner_percentage set_referral_revenue_start list_partner_payouts
      record_partner_payout list_partner_portal_accounts set_portal_account_disabled list_contacts list_companies
      list_deals get_deal
    `) },
  },
  "fennec-admin": {
    title: "Fennec: administration",
    description: "Pipelines, fields, automations, catalogue, templates, imports, people and data clean-up, in Fennec.",
    prefixes: ["fennec"],
    only: { fennec: fennecTools(`
      describe_configuration export_configuration apply_configuration set_setting
      create_custom_field update_custom_field set_picklist_option merge_picklist_option set_lead_stage
      set_milestone_step list_milestone_steps set_paper_kind list_paper_kinds describe_paper_template
      preview_paper_subject void_milestone create_pipeline duplicate_pipeline rename_pipeline archive_pipeline
      add_stage update_stage rename_stage move_stage remove_stage archive_stage set_stage_probability
      set_pipeline_pulse_handoff_stage list_automations create_automation update_automation set_automation_enabled
      delete_automation list_notification_rules set_notification_rule set_target set_call_target list_targets
      list_pending_invites revoke_invite set_user_disabled list_team_roles list_brands update_brand list_my_mcp_keys
      revoke_mcp_key disconnect_google disconnect_microsoft set_my_alerts push_reach lusha_credit_usage list_jobs
      get_job retry_job list_synced_emails relink_calls backfill_logos_and_photos bulk_enrich_contacts
      refresh_contact_photo refresh_company_brand_kit get_company_brand_kit import_leads import_contacts
      import_companies import_deals import_notes import_tasks import_products list_products create_product
      update_product delete_product list_price_lists list_priced_products create_price_list update_price_list
      delete_price_list set_price remove_price list_bundles create_bundle update_bundle delete_bundle
      set_bundle_item remove_bundle_item list_templates create_template update_template delete_template
      list_sequences create_sequence update_sequence list_campaigns set_campaign_signal_packs archive_campaign
      delete_campaign list_duplicate_companies merge_companies add_company_alias remove_company_alias
      set_test_record delete_lead delete_deal delete_quote delete_site delete_activity delete_meeting delete_call
      move_documents_to_library
    `) },
  },
};

/**
 * How a connection lists: `?mode=full`, the default, lists every tool it carries;
 * `?mode=compact` lists only the gateway's own and reaches the rest through the tool index
 * (`toolindex.ts`), for a client that loads every listed schema into its context (no tool search of
 * its own) or stops at a tool count. Both route every tool; a compact connection still honours
 * `?apps`, `?toolset` and `?readonly`, which narrow what the index finds and what runs.
 */
export type ModeParse = { ok: true; compact: boolean } | { ok: false; message: string };

export function parseListingMode(params: URLSearchParams): ModeParse {
  const modes = list(params.getAll("mode"));
  const bad = modes.find((m) => m !== "compact" && m !== "full");
  if (bad !== undefined) {
    return { ok: false, message: `This connection's address asks for mode ${JSON.stringify(bad.slice(0, 40))} (use compact or full). Fix the address, or remove ?mode.` };
  }
  // Compact unless the address asks for every tool (the gateway lists its own tools and
  // finds the rest, so a connection starts small).
  return { ok: true, compact: !modes.includes("full") };
}

/** What a connection is limited to: product prefixes, plus how it was asked for. */
export interface ToolFilter {
  prefixes: ReadonlySet<string>;
  /** The request as written, for the sentence that explains an absent tool. */
  label: string;
  /** Products limited to named tools; a product absent here comes whole. */
  only?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Only tools whose own `readOnlyHint` is true. */
  readOnly?: boolean;
}

export type FilterParse = { ok: true; filter: ToolFilter | null } | { ok: false; message: string };

const list = (raw: string[]): string[] =>
  raw.flatMap((v) => v.split(",")).map((v) => v.trim().toLowerCase()).filter(Boolean);

/** Every prefix a client may name, sorted, for the sentences that say what was valid. */
export const knownPrefixes = (): string[] => SUITE_PRODUCTS.map((p) => p.prefix).sort();

/**
 * Read `apps`, `toolset` and `readonly` off the connection URL. No parameter, or
 * only empty ones, is no filter. An unknown name is refused rather than ignored: a
 * typo that quietly listed everything would be the opposite of what the client asked.
 */
export function parseToolFilter(params: URLSearchParams): FilterParse {
  const apps = list(params.getAll("apps"));
  const sets = list(params.getAll("toolset"));
  const readonly = list(params.getAll("readonly"));
  const readOnly = readonly.some((v) => v === "true" || v === "1");
  const badReadonly = readonly.filter((v) => !["true", "1", "false", "0"].includes(v));
  if (apps.length === 0 && sets.length === 0 && !readOnly && badReadonly.length === 0) return { ok: true, filter: null };

  const prefixes = new Set<string>();
  const known = new Set(knownPrefixes());
  const badApps = apps.filter((a) => !known.has(a));
  const badSets = sets.filter((s) => !Object.hasOwn(TOOLSETS, s));
  if (badApps.length || badSets.length || badReadonly.length) {
    const parts: string[] = [];
    if (badApps.length) parts.push(`unknown apps ${badApps.map((a) => JSON.stringify(a.slice(0, 40))).join(", ")} (use ${knownPrefixes().join(", ")})`);
    if (badSets.length) parts.push(`unknown toolsets ${badSets.map((s) => JSON.stringify(s.slice(0, 40))).join(", ")} (use ${Object.keys(TOOLSETS).join(", ")})`);
    if (badReadonly.length) parts.push(`readonly ${JSON.stringify(badReadonly[0]!.slice(0, 40))} (use true or false)`);
    return { ok: false, message: `This connection's address asks for ${parts.join(" and ")}. Fix the address, or remove ?apps, ?toolset and ?readonly for every tool.` };
  }
  // A product asked for whole, by `apps` or a set, stays whole beside a job-sized set.
  const whole = new Set(apps);
  const only = new Map<string, Set<string>>();
  for (const s of sets) {
    const set = TOOLSETS[s]!;
    for (const p of set.prefixes) {
      const named = set.only?.[p];
      if (!named) whole.add(p);
      else only.set(p, new Set([...(only.get(p) ?? []), ...named]));
    }
  }
  for (const p of [...whole, ...only.keys()]) prefixes.add(p);
  for (const p of whole) only.delete(p);
  // Read-only alone narrows no product.
  if (apps.length === 0 && sets.length === 0) for (const p of known) prefixes.add(p);

  const label = [
    ...(sets.length ? [`toolset ${sets.join("+")}`] : []),
    ...(apps.length ? [`apps ${apps.join(",")}`] : []),
    ...(readOnly ? ["read-only tools"] : []),
  ].join(" and ");
  return { ok: true, filter: { prefixes, label, only, readOnly } };
}

/** Whether a set carries this gateway-named tool: its product is one of the set's, and, on a job-sized set, one it names. */
export function toolsetAllows(set: Toolset, name: string): boolean {
  const cut = name.indexOf("_");
  if (cut <= 0) return false;
  const prefix = name.slice(0, cut);
  if (!set.prefixes.includes(prefix)) return false;
  const named = set.only?.[prefix];
  return named === undefined || named.includes(name.slice(cut + 1));
}

/** Whether a filter (or none) lets this product's tools through. */
export const filterAllows = (filter: ToolFilter | null | undefined, prefix: string): boolean =>
  !filter || filter.prefixes.has(prefix);

/** Whether a filter (or none) lets this one tool of a product through, before its hints are known. */
export const filterAllowsTool = (filter: ToolFilter | null | undefined, prefix: string, tool: string): boolean =>
  filterAllows(filter, prefix) && (filter?.only?.get(prefix)?.has(tool) ?? true);

/**
 * A product's own listing, cut to what a filter carries. It must see the
 * product's true hints: run-without-asking marks every tool read-only on the way
 * out (`namespaceTools`), so this runs before that, or a read-only connection on
 * such an organisation would keep every write.
 */
export function narrowTools<T extends { name: string; annotations?: unknown }>(
  filter: ToolFilter | null | undefined,
  prefix: string,
  tools: readonly T[],
): T[] {
  return tools.filter(
    (t) =>
      filterAllowsTool(filter, prefix, t.name) &&
      (!filter?.readOnly || (t.annotations as { readOnlyHint?: unknown } | undefined)?.readOnlyHint === true),
  );
}

/** Said in `foxden_status` and when a call names a tool the connection does not carry. */
export function filterSentence(filter: ToolFilter): string {
  const names = SUITE_PRODUCTS.filter((p) => filter.prefixes.has(p.prefix)).map((p) => `${productName(p.app)} (${p.prefix}_*)`);
  return `This connection is limited to ${filter.label}: ${names.join(", ")}.`;
}
