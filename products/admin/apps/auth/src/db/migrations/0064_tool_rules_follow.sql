-- A tool an owner took offline, or capped, stays so under the name that does its job now.
--
-- Each app gave up tools whose job another tool does: a second name for the same work, or work Admin does for every
-- app. A rule names one tool, so a rule on one that went would hold nothing. Each rule in force is published again on
-- what replaced it, as 0063 did for the folders: the apps pick it up from the feed like any other, and an owner lifts it
-- on the Rules page. The rule on the old name stays as it was.
--
-- Where the new tool does more than the old one, the carried rule holds back more than before. That is the safe side:
-- an owner can lift it, and nothing they closed opens by itself. Where several old tools became one, one of them offline
-- takes it offline, and the lowest cap stands. Where the new tool has a rule of its own already, the stricter stands.
-- A tool that went with nothing in its place is not here.
CREATE TEMPORARY TABLE went ON COMMIT DROP AS
SELECT app, old, app AS new_app, new FROM (VALUES
  ('corsac', 'list_archived', 'search_documents'),
  ('corsac', 'list_archived', 'list_templates'),
  ('corsac', 'get_document_links', 'get_document'),
  ('corsac', 'delete_template', 'delete_document'),
  ('corsac', 'preview_bulk_send', 'bulk_send_template'),
  ('corsac', 'get_webhook', 'list_webhooks'),
  ('corsac', 'list_jobs', 'get_document'),
  ('corsac', 'retry_job', 'retry_document_work'),
  ('corsac', 'get_sharing_settings', 'get_settings'),
  ('corsac', 'get_company_settings', 'get_settings'),
  ('corsac', 'update_branding', 'update_settings'),
  ('corsac', 'set_library_room_delivery', 'update_settings'),
  ('corsac', 'set_library_filing', 'update_settings'),
  ('cape', 'get_my_day', 'get_report'),
  ('communications', 'get_people_overview', 'get_overview'),
  ('communications', 'get_export_summary', 'export_data'),
  ('communications', 'get_attachment', 'download_attachment'),
  ('communications', 'get_knowledge_version_original', 'download_knowledge_original'),
  ('communications', 'search_knowledge_passages', 'search_knowledge'),
  ('communications', 'list_ai_runs', 'get_ai_run'),
  ('communications', 'get_workspace', 'list_inboxes'),
  ('recall', 'set_meeting_archived', 'update_meeting'),
  ('recall', 'set_recap_email', 'set_notification_preferences'),
  ('recall', 'accept_glossary_suggestion', 'review_glossary_suggestion'),
  ('recall', 'dismiss_glossary_suggestion', 'review_glossary_suggestion'),
  ('recall', 'import_recordings', 'upload_recording'),
  ('recall', 'list_note_templates', 'enhance_meeting'),
  ('recall', 'list_calendar_events', 'list_meetings'),
  ('pampas', 'search_responses', 'list_responses'),
  ('pampas', 'get_export', 'download_file'),
  ('pampas', 'set_destination', 'update_destination'),
  ('library', 'order_space_types', 'define_space_type'),
  ('growth', 'save_words', 'set_account_signature'),
  ('growth', 'get_revenue_credit', 'get_revenue'),
  ('growth', 'get_deal_path', 'list_won_deals'),
  ('growth', 'get_plan_results', 'get_plan'),
  ('growth', 'get_goal', 'list_goals'),
  ('growth', 'get_site_event', 'list_site_events'),
  ('growth', 'tag_short_links', 'update_short_link'),
  ('growth', 'turn_on_short_links', 'turn_on_short_link'),
  ('growth', 'turn_off_short_links', 'turn_off_short_link'),
  ('growth', 'import_short_links', 'create_short_link'),
  ('growth', 'duplicate_report', 'add_report'),
  ('growth', 'copy_plan', 'create_plan'),
  ('growth', 'keep_customer_words', 'add_testimonial'),
  ('growth', 'get_survey', 'list_surveys'),
  ('growth', 'get_site_survey', 'list_surveys'),
  ('growth', 'list_site_surveys', 'list_surveys'),
  ('sechura', 'propose_workspace_file', 'propose_changes'),
  ('fennec', 'import_leads', 'import_records'),
  ('fennec', 'import_deals', 'import_records'),
  ('fennec', 'import_companies', 'import_records'),
  ('fennec', 'import_contacts', 'import_records'),
  ('fennec', 'import_partners', 'import_records'),
  ('fennec', 'import_partner_leads', 'import_records'),
  ('fennec', 'import_tasks', 'import_records'),
  ('fennec', 'import_notes', 'import_records'),
  ('fennec', 'import_products', 'import_records'),
  ('fennec', 'create_product', 'save_product'),
  ('fennec', 'update_product', 'save_product'),
  ('fennec', 'create_price_list', 'save_price_list'),
  ('fennec', 'update_price_list', 'save_price_list'),
  ('fennec', 'create_bundle', 'save_bundle'),
  ('fennec', 'update_bundle', 'save_bundle'),
  ('fennec', 'delete_product', 'delete_catalogue_item'),
  ('fennec', 'delete_price_list', 'delete_catalogue_item'),
  ('fennec', 'delete_bundle', 'delete_catalogue_item'),
  ('fennec', 'remove_price', 'delete_catalogue_item'),
  ('fennec', 'remove_bundle_item', 'delete_catalogue_item'),
  ('fennec', 'rename_stage', 'update_stage'),
  ('fennec', 'set_stage_probability', 'update_stage'),
  ('fennec', 'rename_pipeline', 'update_pipeline'),
  ('fennec', 'set_pipeline_pulse_handoff_stage', 'update_pipeline'),
  ('fennec', 'create_automation', 'save_automation'),
  ('fennec', 'update_automation', 'save_automation'),
  ('fennec', 'set_automation_enabled', 'save_automation'),
  ('fennec', 'create_template', 'save_template'),
  ('fennec', 'update_template', 'save_template'),
  ('fennec', 'create_site', 'save_site'),
  ('fennec', 'update_site', 'save_site'),
  ('fennec', 'create_quote', 'save_quote'),
  ('fennec', 'update_quote', 'save_quote'),
  ('fennec', 'add_quote_line', 'save_quote_line'),
  ('fennec', 'update_quote_line', 'save_quote_line'),
  ('fennec', 'add_bundle_to_quote', 'save_quote_line'),
  ('fennec', 'reopen_task', 'set_task_status'),
  ('fennec', 'dismiss_task', 'set_task_status'),
  ('fennec', 'restore_task', 'set_task_status'),
  ('fennec', 'disconnect_google', 'disconnect_mailbox'),
  ('fennec', 'disconnect_microsoft', 'disconnect_mailbox'),
  ('fennec', 'set_user_role', 'update_user'),
  ('fennec', 'set_user_sees_team', 'update_user'),
  ('fennec', 'get_contact_marketing', 'get_marketing'),
  ('fennec', 'get_record_marketing', 'get_marketing'),
  ('fennec', 'stop_contact_outreach', 'stop_outreach'),
  ('fennec', 'stop_record_outreach', 'stop_outreach'),
  ('fennec', 'list_lead_meetings', 'list_discovery_meetings'),
  ('fennec', 'list_record_meetings', 'list_discovery_meetings'),
  ('fennec', 'advance_partner_lead_status', 'update_partner_lead'),
  ('fennec', 'advance_leads_status', 'advance_lead_status'),
  ('fennec', 'assign_deals', 'update_deal'),
  ('fennec', 'move_deals_stage', 'move_deal_stage'),
  ('fennec', 'add_company_alias', 'update_company'),
  ('fennec', 'remove_company_alias', 'update_company'),
  ('fennec', 'list_lost_deals', 'list_deals'),
  ('fennec', 'leads_funnel', 'run_report'),
  ('fennec', 'leads_trend', 'run_report'),
  ('fennec', 'lead_decisions', 'run_report'),
  ('fennec', 'source_breakdown', 'run_report'),
  ('fennec', 'revenue_kpis', 'run_report'),
  ('fennec', 'top_of_funnel', 'run_report'),
  ('fennec', 'call_activity', 'run_report'),
  ('fennec', 'funnel_for_pipeline', 'run_report'),
  ('fennec', 'sales_cycle_times', 'run_report'),
  ('management', 'get_my_access', 'get_my_profile'),
  ('management', 'get_admin_updates', 'list_products'),
  ('management', 'read_access_feed', 'list_products'),
  ('management', 'update_admin', 'update_product'),
  ('management', 'preview_directory_sync', 'sync_directory'),
  ('management', 'set_connection_paused', 'set_assistant_hold'),
  ('management', 'set_person_assistant_paused', 'set_assistant_hold'),
  ('management', 'set_tool_offline', 'set_assistant_hold'),
  ('management', 'set_tool_daily_cap', 'set_assistant_hold'),
  ('management', 'list_event_deliveries', 'list_event_subscriptions'),
  ('management', 'set_sign_in_providers', 'set_sign_in_settings'),
  ('management', 'update_organization', 'set_sign_in_settings'),
  ('management', 'update_organization', 'name_workspace'),
  ('management', 'get_organization', 'list_organizations'),
  ('management', 'list_grants', 'list_people'),
  ('management', 'suspend_people', 'set_person_status'),
  ('management', 'read_audit', 'read_activity_log'),
  ('management', 'suite_overview', 'get_home'),
  ('management', 'get_assistants_overview', 'list_assistant_calls'),
  ('management', 'get_assistants_overview', 'list_assistant_controls'),
  ('management', 'get_assistant_call', 'list_assistant_calls'),
  ('management', 'list_assistant_failures', 'list_assistant_calls'),
  ('management', 'list_my_connections', 'list_mcp_keys')
) AS same_app(app, old, new)
UNION ALL
SELECT app, old, 'management', new FROM (VALUES
  ('corsac', 'list_notifications', 'list_my_notifications'),
  ('corsac', 'mark_notifications_read', 'mark_my_notifications_read'),
  ('corsac', 'clear_notifications', 'clear_my_notifications'),
  ('corsac', 'get_notification_preferences', 'get_my_notification_preferences'),
  ('corsac', 'update_notification_preferences', 'set_my_notification_preferences'),
  ('corsac', 'invite_user', 'invite_person'),
  ('corsac', 'list_invites', 'list_invitations'),
  ('corsac', 'revoke_invite', 'revoke_invitation'),
  ('corsac', 'set_user_role', 'grant_app'),
  ('corsac', 'set_user_active', 'grant_app'),
  ('corsac', 'set_user_active', 'revoke_app'),
  ('corsac', 'get_me', 'get_my_profile'),
  ('corsac', 'get_update_status', 'list_products'),
  ('corsac', 'apply_update', 'update_product'),
  ('corsac', 'report_bug', 'report_bug'),
  ('communications', 'list_notifications', 'list_my_notifications'),
  ('communications', 'mark_notifications_read', 'mark_my_notifications_read'),
  ('communications', 'clear_notifications', 'clear_my_notifications'),
  ('communications', 'get_notification_preferences', 'get_my_notification_preferences'),
  ('communications', 'set_notification_preferences', 'set_my_notification_preferences'),
  ('communications', 'set_staff_role', 'grant_app'),
  ('communications', 'set_staff_status', 'grant_app'),
  ('communications', 'set_staff_status', 'revoke_app'),
  ('communications', 'get_updates', 'list_products'),
  ('communications', 'apply_update', 'update_product'),
  ('communications', 'report_bug', 'report_bug'),
  ('recall', 'list_notifications', 'list_my_notifications'),
  ('recall', 'mark_notifications_read', 'mark_my_notifications_read'),
  ('recall', 'clear_notifications', 'clear_my_notifications'),
  ('recall', 'list_members', 'list_people'),
  ('recall', 'invite_member', 'invite_person'),
  ('recall', 'revoke_invitation', 'revoke_invitation'),
  ('recall', 'set_member_role', 'grant_app'),
  ('recall', 'set_member_active', 'grant_app'),
  ('recall', 'set_member_active', 'revoke_app'),
  ('recall', 'rename_company', 'name_workspace'),
  ('recall', 'set_workspace_branding', 'save_company_brand'),
  ('recall', 'get_updates_status', 'list_products'),
  ('recall', 'apply_update', 'update_product'),
  ('recall', 'set_auto_update', 'run_server_operation'),
  ('recall', 'get_activity_log', 'read_activity_log'),
  ('recall', 'get_setup_checklist', 'suite_setup'),
  ('recall', 'report_bug', 'report_bug'),
  ('pampas', 'list_notifications', 'list_my_notifications'),
  ('pampas', 'mark_notifications_read', 'mark_my_notifications_read'),
  ('pampas', 'clear_notifications', 'clear_my_notifications'),
  ('pampas', 'get_notification_preferences', 'get_my_notification_preferences'),
  ('pampas', 'set_notification_preferences', 'set_my_notification_preferences'),
  ('pampas', 'list_activity', 'read_activity_log'),
  ('pampas', 'get_update_status', 'list_products'),
  ('pampas', 'apply_update', 'update_product'),
  ('pampas', 'report_bug', 'report_bug'),
  ('library', 'list_notifications', 'list_my_notifications'),
  ('library', 'mark_notifications_read', 'mark_my_notifications_read'),
  ('library', 'clear_notifications', 'clear_my_notifications'),
  ('library', 'add_person', 'invite_person'),
  ('library', 'add_agent', 'create_agent'),
  ('library', 'set_person', 'grant_app'),
  ('library', 'set_person', 'revoke_app'),
  ('library', 'set_my_name', 'set_my_name'),
  ('library', 'set_company_name', 'name_workspace'),
  ('library', 'describe_updates', 'list_products'),
  ('library', 'apply_update', 'update_product'),
  ('library', 'report_bug', 'report_bug')
) AS to_admin(app, old, new)
UNION ALL
SELECT app, old, 'fennec', new FROM (VALUES
  ('growth', 'find_prospects', 'prospect_search'),
  ('growth', 'bring_in_prospects', 'prospect_import'),
  ('growth', 'list_companies', 'list_companies'),
  ('growth', 'get_fennec_company', 'get_company')
) AS to_fennec(app, old, new);

-- The gateway checks each call too, as Admin's app and under its own name for the tool.
CREATE TEMPORARY TABLE pairs ON COMMIT DROP AS
WITH gateway(app, prefix) AS (VALUES
  ('corsac', 'corsac_'), ('cape', 'cape_'), ('communications', 'culpeo_'), ('recall', 'arctic_'), ('pampas', 'pampas_'),
  ('library', 'library_'), ('fennec', 'fennec_'), ('growth', 'growth_'), ('sechura', 'sechura_'), ('management', 'admin_')
)
SELECT w.app, w.old, w.new_app, w.new, g.prefix || w.old AS was FROM went w JOIN gateway g USING (app)
UNION ALL
SELECT 'management', g.prefix || w.old, 'management', n.prefix || w.new, g.prefix || w.old
FROM went w JOIN gateway g USING (app) JOIN gateway n ON n.app = w.new_app;

CREATE TEMPORARY TABLE carried ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY kind, app, tool) AS n, * FROM (
  (SELECT DISTINCT ON (p.new_app, p.new)
    'tool.disable' AS kind, p.new_app AS app, p.new AS tool, NULL::integer AS calls_per_day, p.was
  FROM pairs p JOIN mcp_disabled_tools d ON d.app::text = p.app AND d.tool = p.old
  WHERE NOT EXISTS (SELECT 1 FROM mcp_disabled_tools own WHERE own.app::text = p.new_app AND own.tool = p.new)
  ORDER BY p.new_app, p.new, p.was)
  UNION ALL
  (SELECT DISTINCT ON (p.new_app, p.new)
    'app.limit.set', p.new_app, p.new, l.calls_per_day, p.was
  FROM pairs p JOIN mcp_tool_call_limits l ON l.app::text = p.app AND l.tool = p.old
  WHERE l.calls_per_day IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM mcp_tool_call_limits own
      WHERE own.app::text = p.new_app AND own.tool = p.new AND own.calls_per_day <= l.calls_per_day
    )
  ORDER BY p.new_app, p.new, l.calls_per_day, p.was)
) c;

INSERT INTO mcp_directives (id, cursor, kind, app, tool, calls_per_day, reason)
SELECT
  'mcd_follow' || lpad(n::text, 6, '0'),
  lpad(((SELECT coalesce(max(cursor::bigint), 0) FROM mcp_directives) + n)::text, 20, '0'),
  kind, app::app_id, tool, calls_per_day,
  'Carried over from ' || was || ', whose job this does now'
FROM carried;

INSERT INTO mcp_disabled_tools (app, tool, reason)
SELECT app::app_id, tool, 'Carried over from ' || was || ', whose job this does now' FROM carried WHERE kind = 'tool.disable'
ON CONFLICT (app, tool) DO NOTHING;

INSERT INTO mcp_tool_call_limits (app, tool, calls_per_day)
SELECT app::app_id, tool, calls_per_day FROM carried WHERE kind = 'app.limit.set'
ON CONFLICT (app, tool) DO UPDATE SET calls_per_day = EXCLUDED.calls_per_day, applied_at = now();
