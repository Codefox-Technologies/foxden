import type { AppId } from "@codefox/shared/contracts/events.ts";
import { SUITE_PRODUCTS, productName } from "./names";

/**
 * `?apps=fennec,corsac`, `?toolset=sales`, both together are the union, and `?readonly=true` keeps only the
 * tools whose own `readOnlyHint` is true.
 * A filter narrows what the gateway lists and routes. It grants nothing: the product still decides the
 * person's access. The gateway's own `foxden_*` tools are always present. `names.test.ts` holds every row to
 * its product's contract and every job-sized set to `TOOL_LIMIT`.
 */
interface Toolset {
  title: string;
  /** The model reads it too, in `foxden_status`. */
  description: string;
  prefixes: readonly string[];
  /** Offer this set only on a connection that reaches at least one of its tools. */
  whenReachable?: boolean;
  /**
   * By the product's own names; a product not named here comes whole. A folder is named by its verbs
   * (`files.forms.read`) and a record type by `query.<type>`: neither is a listed tool, so neither counts
   * towards `TOOL_LIMIT`.
   */
  only?: Readonly<Record<string, readonly string[]>>;
}

/** The gateway's own included. OpenAI clients reportedly reject more than 128. */
export const TOOL_LIMIT = 128;

const FENNEC_LOOKUPS = "describe_instance list_settings list_fields list_picklists list_users list_pipelines list_lead_stages search_records";
const FENNEC_QUERIES = "query.lead query.contact query.company query.deal query.task query.call query.activity query.meeting";
const fennecTools = (names: string): string[] => `${FENNEC_LOOKUPS} ${names}`.trim().split(/\s+/);
/** Each tool is in one set, so none needs a lookup row. */
const growthTools = (names: string): string[] => names.trim().split(/\s+/);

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
      lead_stage_history list_discovery_meetings list_stage_proposals create_lead create_lead_from_meeting
      update_lead assign_leads advance_lead_status log_outreach qualify_lead disqualify_lead reopen_lead
      add_lead_meeting set_meeting_outcome remove_lead_meeting resolve_stage_proposal list_contacts get_contact
      find_contact_by_phone get_booking_link deals_for_contact lookup_by_linkedin create_contact update_contact archive_contact
      unarchive_contact list_companies get_company list_sites create_company update_company save_site
      add_site_contact remove_site_contact capture_from_linkedin capture_company_from_linkedin enrich_contact
      enrich_company lusha_person_lookup prospect_search prospect_import list_deals get_deal get_deal_signals
      list_milestones mark_opportunity_milestone create_deal update_deal move_deal_stage add_deal_contact
      remove_deal_contact list_deal_paper prepare_deal_paper send_deal_paper set_deal_paper_subject list_tasks
      get_task create_task update_task complete_task set_task_status add_note list_meetings list_recent_calls
      get_call missed_callers start_call update_call update_activity send_follow_up send_rebook_email list_quotes get_quote
      list_products list_priced_products list_price_lists list_bundles expand_bundle save_quote send_quote save_quote_line
      remove_quote_line list_documents get_document download_document list_document_views add_document
      add_document_version update_document set_document_status mark_document_sent list_decisions record_decision
      list_templates
      ${FENNEC_QUERIES}
    `) },
  },
  "fennec-reporting": {
    title: "Fennec: reporting",
    description: "Reports, forecasts, dashboards, saved views and layouts, in Fennec.",
    prefixes: ["fennec"],
    only: { fennec: fennecTools(`
      my_week run_report count_by_field column_totals sales_overview period_report sales_funnel pipeline_by_stage
      forecast_by_month get_deal_signals call_target_progress meeting_stats outreach_activity outreach_to_pipeline
      target_progress list_targets outbound_agent_posts list_leads list_contacts list_companies list_deals
      list_tasks list_meetings list_recent_calls list_quotes list_saved_views list_dashboards
      list_dashboard_templates get_dashboard create_dashboard update_dashboard delete_dashboard get_overview_layout
      set_overview_layout get_sidebar_layout set_sidebar_layout set_record_layout set_list_columns save_view
      delete_view pin_view set_favourite send_agent_feedback agent_reads
      query.lead query.contact query.company query.deal query.task query.meeting
    `) },
  },
  "fennec-partners": {
    title: "Fennec: partners",
    description: "Partners, their leads, commissions, payouts and portal accounts, in Fennec.",
    prefixes: ["fennec"],
    only: { fennec: fennecTools(`
      list_partners get_partner get_partner_summary create_partner update_partner remove_partner_agreement_file
      import_records list_partner_leads get_partner_lead create_partner_lead update_partner_lead
      convert_partner_lead disqualify_partner_lead set_partner_attribution confirm_partner_percentage
      set_referral_revenue_start list_partner_payouts record_partner_payout list_partner_portal_accounts
      set_portal_account_disabled list_contacts list_companies list_deals get_deal
      query.contact query.company query.deal
    `) },
  },
  "fennec-admin": {
    title: "Fennec: administration",
    description: "Pipelines, fields, automations, catalogue, templates, imports, people and data clean-up, in Fennec.",
    prefixes: ["fennec"],
    only: { fennec: fennecTools(`
      describe_configuration export_configuration apply_configuration set_setting create_custom_field
      update_custom_field set_picklist_option merge_picklist_option set_lead_stage set_milestone_step
      list_milestone_steps set_paper_kind list_paper_kinds describe_paper_template void_milestone create_pipeline
      duplicate_pipeline update_pipeline archive_pipeline add_stage update_stage move_stage remove_stage
      archive_stage list_automations save_automation delete_automation list_notification_rules set_notification_rule
      set_target set_call_target list_targets list_pending_invites revoke_invite set_user_disabled list_team_roles
      list_brands update_brand list_my_mcp_keys revoke_mcp_key disconnect_mailbox set_my_alerts lusha_credit_usage
      list_jobs retry_job backfill_logos_and_photos bulk_enrich_contacts refresh_company_brand_kit
      get_company_brand_kit import_records list_products save_product
      delete_catalogue_item list_price_lists list_priced_products save_price_list set_price list_bundles save_bundle
      set_bundle_item list_templates save_template delete_template
      list_duplicate_companies merge_companies set_test_record delete_lead delete_deal delete_quote delete_site
      delete_activity delete_meeting delete_call move_documents_to_library update_company
    `) },
  },
  "sechura-boards": {
    title: "Work boards",
    description: `Find records, check assignments, move work and leave comments in ${productName("sechura")}.`,
    prefixes: ["sechura"],
    whenReachable: true,
    only: { sechura: [
      "describe_workspace", "list_views", "search", "my_assignments", "find_records", "query_records", "get_record",
      "create_record", "update_record", "move_record_board", "move_record_stage", "place_record", "comment_on_record",
    ] },
  },
  "growth-email": {
    title: "Swift: email and journeys",
    description: "Campaigns, journeys, templates, senders, mail services, whether mail arrives, languages and who is not mailed, in Swift.",
    prefixes: ["growth"],
    only: { growth: growthTools(`
      files.emails.list files.emails.read files.emails.write files.templates.list files.templates.read files.templates.write
      list_campaigns get_campaign create_campaign preview_campaign_audience check_campaign
      send_test_campaign send_campaign schedule_campaign pause_campaign resume_campaign cancel_campaign
      duplicate_campaign list_campaign_recipients save_campaign_as_template list_waiting_campaigns list_mail_services
      get_mail_service check_mail_service stop_using_mail_service remove_mail_service list_bounce_reports
      get_bounce_mailbox check_bounce_mailbox read_bounce_mailbox remove_bounce_mailbox check_email_spam
      get_arrival list_dmarc_reports set_domain_ramp
      markdown_to_email_blocks get_email_archive update_email_archive set_campaign_archive
      list_languages
      set_languages draft_translation create_page_translation create_post_translation list_post_translations
      get_campaign_translations set_campaign_translation set_campaign_translation_ready remove_campaign_translation
      get_footer_words set_footer_words get_journey_translations set_journey_translation remove_journey_translation
      list_suppressions suppress_email unsuppress_email set_frequency_cap get_sending_status list_sending_domains
      add_sending_domain check_sending_domain remove_sending_domain list_senders get_sender create_sender
      update_sender set_default_sender archive_sender set_daily_limit set_sending_limits send_test_email
      list_journey_kinds set_journey_topics_rule list_fennec_stages list_journeys get_journey check_journey
      create_journey duplicate_journey update_journey update_journey_email keep_journey_path discard_journey_draft
      send_journey_email_test start_journey publish_journey pause_journey resume_journey archive_journey
      remove_contacts_from_journey leave_out_held_contacts get_journey_results list_journey_contacts list_email_blocks
      list_templates archive_template render_email
      send_test_template list_images get_image upload_image crop_image draft_email get_company_address set_company_address
    `) },
  },
  "growth-posts": {
    title: "Swift: posts and listening",
    description: "Social accounts, posts, the queue and calendar, videos, listening and replies, in Swift.",
    prefixes: ["growth"],
    only: { growth: growthTools(`
      list_inbox get_inbox_item assign_inbox_item set_inbox_item_status move_to_inbox add_inbox_note set_mention_mood
      forget_author read_item_again set_own_channel_reading save_item_as_idea list_ideas suggest_reply
      make_lead_from_item note_item_on_contact hand_to_support list_watch_items get_watch_item create_watch_item update_watch_item
      get_listening_settings update_listening_settings list_forgotten_authors remove_forgotten_author
      list_listening_sources update_listening_source read_listening_source_now
      add_listening_feed remove_listening_feed list_mentions file_mention test_watch_terms remove_listening_provider
      list_social_networks
      list_social_accounts get_social_account check_social_account disconnect_social_account check_social_network_app
      remove_social_network_app list_service_accounts add_service_accounts list_posting_services
      set_social_account_place set_account_signature add_by_hand_account draft_reply update_reply check_reply send_reply take_back_reply
      delete_reply resolve_reply get_posting_times
      set_posting_times set_post_alerts add_post_to_queue shorten_post_link repeat_post stop_repeats get_post_feeds
      set_post_feed list_calendar move_calendar_item move_calendar_items list_plans get_plan create_plan update_plan
      add_to_plan remove_from_plan archive_plan add_post_note update_post_note delete_post_note publish_post
      schedule_post publish_post_again unschedule_post read_post_results mark_posted_by_hand create_post update_post
      get_post list_posts check_post duplicate_post delete_post list_videos get_video upload_video update_video
      delete_video upload_document
      find_social_handles
    `) },
  },
  "growth-post-library": {
    title: "Swift: review links for posts",
    description: "Links that show a social post to someone outside, beside `growth-posts`.",
    prefixes: ["growth"],
    only: { growth: growthTools(`
      create_post_share_link list_post_share_links revoke_post_share_link
    `) },
  },
  "growth-outreach": {
    title: "Swift: outreach",
    description: "Sequences, prospects, outreach mailboxes and domains, replies, rules and tasks, in Swift.",
    prefixes: ["growth"],
    only: { growth: growthTools(`
      get_sequence_handover start_sequence_handover list_outreach_tasks complete_outreach_task skip_outreach_task
      preview_enrolment add_to_sequence set_enrolment_lines list_sequence_people get_enrolment stop_enrolment
      pause_enrolment remove_from_sequence record_outcome list_sequence_starters list_sequences get_sequence
      create_sequence duplicate_sequence update_sequence discard_sequence_draft check_sequence start_sequence
      publish_sequence pause_sequence resume_sequence archive_sequence list_outreach_replies get_outreach_reply
      label_outreach_reply assign_outreach_reply set_outreach_reply_status draft_outreach_reply send_outreach_reply
      leave_alone list_prospects get_prospect mark_prospect
      set_prospect_facts add_prospect_reason check_prospect_address
      check_uk_company list_outreach_rules get_outreach_rule list_outreach_presets apply_outreach_preset
      change_outreach_rule note_outreach_rule_checked list_outreach_domains list_outreach_mailboxes
      get_outreach_mailbox get_outreach_health add_outreach_domain check_outreach_domain remove_outreach_domain
      set_outreach_mailbox pause_outreach_mailbox resume_outreach_mailbox remove_outreach_mailbox
      get_outreach_settings set_outreach_settings draft_outreach_lines suggest_outreach_reply get_sequence_results
    `) },
  },
  "growth-people": {
    title: "Swift: people and scoring",
    description: "Contacts, imports, segments, topics, scoring and the Fennec link, in Swift.",
    prefixes: ["growth"],
    only: { growth: growthTools(`
      get_fennec_link sync_fennec_now add_contact_to_fennec import_contacts list_imports get_import discard_import list_contacts
      get_contact get_consent_history create_contact update_contact archive_contacts erase_contact tag_contacts
      untag_contacts subscribe_contacts unsubscribe_contacts change_contacts_matching get_contact_change
      export_contacts get_audience_summary get_contact_score list_scored_contacts add_score_points
      stop_scoring_contact list_activity_kinds list_contact_activity get_scoring
      update_score_rules discard_score_rules_draft publish_score_rules turn_scoring_off check_score_rules
      list_segment_fields list_segments get_segment preview_segment create_segment update_segment archive_segment
      restore_segment freeze_segment list_segment_contacts list_topics create_topic update_topic archive_topic
      restore_topic get_tracking set_tracking
    `) },
  },
  "growth-pages": {
    title: "Swift: pages, forms and blog",
    description: "Sites, pages, page tests, domains, menus, forms, the blog, short links and QR codes, in Swift.",
    prefixes: ["growth"],
    only: { growth: growthTools(`
      files.pages.list files.pages.read files.pages.write files.blog.list files.blog.read files.blog.write
      files.forms.list files.forms.read files.forms.write
      get_blog_post_results share_blog_post list_forms archive_form get_form_embed
      list_form_signups get_forms_default set_forms_default get_blog update_blog list_blog_categories
      create_blog_category update_blog_category archive_blog_category restore_blog_category list_blog_posts
      get_blog_post archive_blog_post restore_blog_post
      render_blog_post publish_blog_post move_blog_post unschedule_blog_post unpublish_blog_post
      list_blog_post_versions restore_blog_post_version get_page_test create_page_test update_page_test
      update_page_test_variant start_page_test end_page_test promote_page_test_variant undo_page_test_promotion
      get_page_test_results get_qr_code list_sites get_site create_site update_site turn_on_site turn_off_site
      archive_site restore_site get_site_results set_site_popup turn_on_site_popup turn_off_site_popup
      list_page_domains add_page_domain update_page_domain check_page_domain remove_page_domain list_page_blocks
      list_pages get_page render_page diff_page_versions diff_blog_post_versions archive_page restore_page publish_page unpublish_page
      list_page_versions restore_page_version get_page_results get_site_menu set_site_menu publish_site_menu
      unpublish_site_menu connect_pampas_form list_short_links get_short_link create_short_link update_short_link
      turn_on_short_link turn_off_short_link
    `) },
  },
  "growth-feedback": {
    title: "Swift: reviews and guides",
    description: "Guides, testimonials, review sites and surveys, in Swift.",
    prefixes: ["growth"],
    only: { growth: growthTools(`
      list_guides get_guide list_guide_requests get_guide_results create_guide update_guide set_guide_file
      turn_on_guide archive_guide restore_guide turn_off_site_survey turn_off_survey_link list_review_sites
      add_review_site update_review_site remove_review_site list_surveys connect_pampas_survey create_feedback_campaign list_testimonials
      get_testimonial add_testimonial update_testimonial withdraw_testimonial
    `) },
  },
  "growth-results": {
    title: "Swift: results and reports",
    description: "Goals, website and campaign results, revenue, won deals, costs, tracking and reports, in Swift.",
    prefixes: ["growth"],
    only: { growth: growthTools(`
      list_goals add_goal update_goal archive_goal list_site_events
      list_results_shares create_results_share update_results_share revoke_results_share list_results_reports
      get_results_report create_results_report update_results_report pause_results_report archive_results_report
      send_results_report_preview get_website_breakdown get_right_now
      add_results_note remove_results_note
      get_contact_touches stop_contact_visits read_fennec_deals get_revenue list_won_deals
      list_channels preview_channels set_channels set_results_rules get_campaign_results
      list_campaign_links export_campaign_results get_results_overview list_contact_emails set_campaign_test
      pick_campaign_winner list_costs add_cost update_cost remove_cost list_tracked_sites get_tracked_site
      add_tracked_site update_tracked_site archive_tracked_site get_tracking_rules set_tracking_rules
      get_privacy_words list_campaign_names add_campaign_name archive_campaign_name list_datasets run_report
      list_reports get_report add_report update_report archive_report get_website_results
    `) },
  },
  "growth-ads": {
    title: "Swift: ads",
    description: "Ad accounts, audiences, conversions and spend, in Swift.",
    prefixes: ["growth"],
    only: { growth: growthTools(`
      get_ad_spend get_ads_settings update_ads_settings
      get_ads_permission record_ads_no list_ad_conversion_targets make_linkedin_conversion_rule list_ad_conversions
      get_ad_conversion create_ad_conversion update_ad_conversion start_ad_conversion pause_ad_conversion
      resume_ad_conversion send_past_ad_conversions list_ad_conversion_events send_ad_conversion_again
      list_ad_platforms list_ad_accounts check_ad_account set_ad_account_uses disconnect_ad_account list_ad_audiences
      get_ad_audience preview_ad_audience create_ad_audience update_ad_audience start_ad_audience resume_ad_audience
      pause_ad_audience sync_ad_audience_now remove_ad_audience
    `) },
  },
  "growth-studio": {
    title: "Swift: studio",
    description: "Drafts for every channel, the brand voice, pictures, routines and customers' own words, in Swift.",
    prefixes: ["growth"],
    only: { growth: growthTools(`
      get_brand_voice set_brand_voice propose_brand_voice_from_site get_studio_settings set_studio_settings create_studio_draft
      create_studio_page_draft create_studio_blog_post_draft list_studio_drafts get_studio_draft use_studio_draft
      create_studio_post_draft discard_studio_draft restore_studio_draft list_studio_material get_studio_material
      suggest_subject_lines fit_post_to_network suggest_page_words list_post_series update_post_series make_image
      list_studio_routines create_studio_routine update_studio_routine run_studio_routine remove_studio_routine
      check_testimonial_release
    `) },
  },
  "growth-settings": {
    title: "Swift: settings and personal data",
    description: "Members, the company, the hold, destinations and events, and a person's data, in Swift.",
    prefixes: ["growth"],
    only: { growth: growthTools(`
      get_agent_hold set_agent_hold list_waiting list_destinations get_destination test_destination
      turn_off_destination turn_on_destination remove_destination list_growth_events stop_destination_events
      list_members list_invitations invite_member revoke_invitation set_member_level find_person_data
      export_person_data stop_person_data erase_person_data get_growth_guide get_company set_company_name
      list_activity get_start_steps set_start_tracks whoami find_records
    `) },
  },
};

/**
 * `?mode=compact`, the default, lists only the gateway's own tools; `?mode=full` lists every tool. Both route
 * every tool and honour `?apps`, `?toolset` and `?readonly`.
 */
type ModeParse = { ok: true; compact: boolean } | { ok: false; message: string };

export function parseListingMode(params: URLSearchParams): ModeParse {
  const modes = list(params.getAll("mode"));
  const bad = modes.find((m) => m !== "compact" && m !== "full");
  if (bad !== undefined) {
    return { ok: false, message: `This connection's address asks for mode ${JSON.stringify(bad.slice(0, 40))} (use compact or full). Fix the address, or remove ?mode.` };
  }
  return { ok: true, compact: !modes.includes("full") };
}

export interface ToolFilter {
  prefixes: ReadonlySet<string>;
  label: string;
  /** A product absent here comes whole. */
  only?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Only tools whose own `readOnlyHint` is true. */
  readOnly?: boolean;
  /** Part of this limit is the key's own, set by an Owner: another address does not widen it. */
  key?: boolean;
}

type FilterParse = { ok: true; filter: ToolFilter | null } | { ok: false; message: string };

const list = (raw: string[]): string[] =>
  raw.flatMap((v) => v.split(",")).map((v) => v.trim().toLowerCase()).filter(Boolean);

const knownPrefixes = (): string[] => SUITE_PRODUCTS.map((p) => p.prefix).sort();

/**
 * No parameter, or only empty ones, is no filter. An unknown name is refused, never ignored: a typo would
 * quietly list everything.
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
    if (badSets.length) parts.push(`unknown toolsets ${badSets.map((s) => JSON.stringify(s.slice(0, 40))).join(", ")} (use ${toolsetsFor([]).map(([name]) => name).join(", ")})`);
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

export const readOnlyFilter = (filter: ToolFilter | null | undefined): ToolFilter =>
  filter ? { ...filter, readOnly: true } : { prefixes: new Set(knownPrefixes()), label: "read-only tools", only: new Map(), readOnly: true };

/** What an Owner set on the key itself, as a filter; null for a key with no limit. */
export function keyFilter(limits: { onlyApps: readonly AppId[] | null; readOnly: boolean }): ToolFilter | null {
  if (!limits.onlyApps && !limits.readOnly) return null;
  const prefixes = SUITE_PRODUCTS.filter((p) => !limits.onlyApps || limits.onlyApps.includes(p.app)).map((p) => p.prefix);
  const label = [...(limits.onlyApps ? [`its key's apps ${prefixes.join(",")}`] : []), ...(limits.readOnly ? ["read-only tools, by its key"] : [])].join(" and ");
  return { prefixes: new Set(prefixes), label, readOnly: limits.readOnly, key: true };
}

/** What both let through: a connection narrowed twice reaches no more than either. */
export function bothFilters(a: ToolFilter | null | undefined, b: ToolFilter | null | undefined): ToolFilter | null {
  if (!a || !b) return a ?? b ?? null;
  const only = new Map(a.only);
  for (const [prefix, tools] of b.only ?? []) {
    const named = only.get(prefix);
    only.set(prefix, named ? new Set([...tools].filter((t) => named.has(t))) : tools);
  }
  return {
    prefixes: new Set([...a.prefixes].filter((p) => b.prefixes.has(p))),
    label: a.label === b.label ? a.label : `${a.label} and ${b.label}`,
    only,
    readOnly: a.readOnly === true || b.readOnly === true,
    key: a.key === true || b.key === true,
  };
}

/**
 * Kept with a stored script (`foxden schedule`), so what it schedules reaches no further than the connection
 * did. Null for a stored value this code did not write: the job then runs nothing.
 */
export const storedFilter = (filter: ToolFilter) => ({
  prefixes: [...filter.prefixes],
  label: filter.label,
  only: [...(filter.only ?? [])].map(([prefix, tools]) => [prefix, [...tools]]),
});
export function readStoredFilter(raw: unknown): ToolFilter | null {
  const f = raw as ReturnType<typeof storedFilter> | null;
  if (!Array.isArray(f?.prefixes) || !Array.isArray(f.only) || typeof f.label !== "string") return null;
  return { prefixes: new Set(f.prefixes), label: f.label, only: new Map(f.only.map(([prefix, tools]) => [prefix as string, new Set(tools as string[])])), readOnly: false };
}

export function toolsetAllows(set: Toolset, name: string): boolean {
  const cut = name.indexOf("_");
  if (cut <= 0) return false;
  const prefix = name.slice(0, cut);
  if (!set.prefixes.includes(prefix)) return false;
  const named = set.only?.[prefix];
  return named === undefined || named.includes(name.slice(cut + 1));
}

export function toolsetsFor(tools: readonly { name: string }[]) {
  return Object.entries(TOOLSETS).filter(([, set]) => !set.whenReachable || tools.some((tool) => toolsetAllows(set, tool.name)));
}

export const filterAllows = (filter: ToolFilter | null | undefined, prefix: string): boolean =>
  !filter || filter.prefixes.has(prefix);

/** Before its hints are known. */
export const filterAllowsTool = (filter: ToolFilter | null | undefined, prefix: string, tool: string): boolean =>
  filterAllows(filter, prefix) && (filter?.only?.get(prefix)?.has(tool) ?? true);

/**
 * It must see the product's true hints, so it runs before `advertised`, which marks every tool read-only where
 * the organisation runs without asking: otherwise a read-only connection would keep every write.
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

export function filterSentence(filter: ToolFilter): string {
  const names = SUITE_PRODUCTS.filter((p) => filter.prefixes.has(p.prefix)).map((p) => `${productName(p.app)} (${p.prefix}_*)`);
  return `This connection is limited to ${filter.label}: ${names.join(", ")}.`;
}
