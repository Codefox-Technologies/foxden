---
title: Fennec agent tools
type: reference
generated: products/crm/src/mcp/mcp-contract.json
order: 10
---

# Fennec agent tools

This page is generated from the code. To change it, change the code it is read from.

Fennec offers 344 tools to AI agents. An agent reaches them through the Foxden gateway, under the names below. Parameters in bold are required. A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).

| Tool | Parameters |
| --- | --- |
| `fennec_accept_campaign_prospect` | ownerId, **prospectId**, rejectionOverrideReason, selectedCompanyId |
| `fennec_add_bundle_to_quote` | **bundleId**, **quoteId** |
| `fennec_add_company_alias` | **alias**, **companyId** |
| `fennec_add_deal_contact` | contactId, **dealId**, leadId |
| `fennec_add_document` | audience, **companyId**, confidential, contentType, dealId, fileBase64, fileName, kind, note, source, status, text, **title** |
| `fennec_add_document_version` | contentType, **documentId**, fileBase64, fileName, note, text |
| `fennec_add_lead_as_partner_lead` | **leadId**, partnershipNature |
| `fennec_add_lead_meeting` | **bookedAt**, **leadId**, **scheduledAt** |
| `fennec_add_note` | **body**, companyId, contactId, dealId, durationMinutes, followUpDays, followUpTitle, kind, outcomeSummary, participants |
| `fennec_add_quote_line` | description, discountPct, productId, quantity, **quoteId**, taxPct, unit, unitPrice |
| `fennec_add_site_contact` | **contactId**, **siteId** |
| `fennec_add_stage` | **name**, **pipelineId**, role |
| `fennec_advance_lead_status` | earlierMoveWasMistake, **leadId**, meetingHappenedAt, **to** |
| `fennec_advance_leads_status` | **leadIds**, **to** |
| `fennec_advance_partner_lead_status` | **partnerLeadId**, **to** |
| `fennec_agent_reads` | companyId, contactId, leadId |
| `fennec_apply_configuration` | **configuration**, confirm, dryRun |
| `fennec_apply_update` | confirm, tag |
| `fennec_archive_campaign` | **campaignId**, confirm |
| `fennec_archive_contact` | confirm, **contactId** |
| `fennec_archive_pipeline` | confirm, **pipelineId** |
| `fennec_archive_stage` | confirm, moveTo, **pipeline**, **stageSlug** |
| `fennec_ask_copilot` | **message**, threadId |
| `fennec_assign_campaign_prospect` | **ownerId**, **prospectId** |
| `fennec_assign_deals` | **dealIds**, **ownerId** |
| `fennec_assign_leads` | **leadIds**, **ownerId** |
| `fennec_automatic_stage_moves` | days, limit, reversedOnly |
| `fennec_backfill_logos_and_photos` | run |
| `fennec_bulk_enrich_contacts` | **contactIds** |
| `fennec_call_activity` | campaign, direction, from, outcome, ownerId, periodDays, to |
| `fennec_call_target_progress` | ownerId |
| `fennec_capture_company_from_linkedin` | about, industry, location, name, providers, size, tagline, **url**, website |
| `fennec_capture_from_linkedin` | about, company, directPhone, doNotCall, email, firstName, headline, hqPhone, jobTitle, lastName, location, name, phone, photoSource, photoUrl, providers, **url**, website |
| `fennec_clear_my_notifications` | confirm, ids |
| `fennec_column_totals` | **columns**, leadSource, **list**, ownerId, pipeline, query, region, status |
| `fennec_complete_task` | **taskId** |
| `fennec_confirm_partner_percentage` | **dealId**, extraConfirm, **partnerPct** |
| `fennec_connect_mailbox` | **provider** |
| `fennec_convert_campaign_prospect` | **contactId**, **prospectId** |
| `fennec_convert_partner_lead` | agreementNotes, agreementSigned, agreementSignedAt, agreementUrl, commissionFixedAmount, commissionFixedCurrency, commissionKind, commissionPct, kind, **name**, **partnerLeadId**, partnershipNature |
| `fennec_count_by_field` | field, leadSource, **list**, ownerId, query, region, status |
| `fennec_create_automation` | **actions**, brandId, conditions, enabled, **name**, **trigger** |
| `fennec_create_bundle` | description, **name** |
| `fennec_create_company` | accountOwnerId, companySize, customFields, linkedinUrl, location, **name**, phone, vertical, website |
| `fennec_create_contact` | allowDuplicate, companyName, directPhone, email, **firstName**, hqPhone, jobTitle, lastName, linkedinUrl, notes, phone |
| `fennec_create_custom_field` | **entity**, inList, key, **label**, options, target, **type** |
| `fennec_create_dashboard` | asTemplate, copyOf, filters, name, tabs, template, visibility, widgets |
| `fennec_create_deal` | companyId, **contactId**, currency, customFields, expectedClose, location, ownerId, **pipelineId**, stageId, **title**, value |
| `fennec_create_lead` | allowDuplicate, company, companySize, customFields, directPhone, email, hqPhone, jobTitle, leadSource, linkedinUrl, location, message, **name**, phone, source, vertical |
| `fennec_create_lead_from_meeting` | **meetingId** |
| `fennec_create_partner` | agreementNotes, agreementSigned, agreementSignedAt, agreementUrl, commissionFixedAmount, commissionFixedCurrency, commissionKind, commissionPct, companyId, **contactId**, kind, location, **name**, partnershipNature, paymentNotes, paymentReference, startDate |
| `fennec_create_partner_lead` | company, email, jobTitle, kind, linkedinUrl, location, message, **name**, partnershipNature, phone, source |
| `fennec_create_pipeline` | brandId, **name** |
| `fennec_create_price_list` | **currency**, department, isDefault, **name** |
| `fennec_create_product` | description, **name**, sku, unit |
| `fennec_create_quote` | **dealId**, discountPct, name, notes, priceListId, quoteDate, status, taxPct |
| `fennec_create_sequence` | **brandId**, description, isActive, **name**, steps |
| `fennec_create_site` | address, **companyId**, location, **name** |
| `fennec_create_task` | body, companyId, contactId, dealId, dueAt, kind, ownerId, partnerId, **title** |
| `fennec_create_template` | **bodyHtml**, **brandId**, isActive, **name**, slug, **subject** |
| `fennec_deals_for_contact` | **contactId**, limit, offset |
| `fennec_decide_copilot_proposal` | confirm, **decision**, **messageId** |
| `fennec_delete_activity` | **activityId**, confirm |
| `fennec_delete_automation` | confirm, **id** |
| `fennec_delete_bundle` | **bundleId**, confirm |
| `fennec_delete_call` | **callId**, confirm |
| `fennec_delete_campaign` | **campaignId**, confirm |
| `fennec_delete_company` | **companyId**, confirm |
| `fennec_delete_dashboard` | confirm, **dashboardId** |
| `fennec_delete_deal` | confirm, **dealId** |
| `fennec_delete_lead` | confirm, **leadId** |
| `fennec_delete_meeting` | confirm, **meetingId** |
| `fennec_delete_price_list` | confirm, **priceListId** |
| `fennec_delete_product` | confirm, **productId** |
| `fennec_delete_quote` | confirm, **quoteId** |
| `fennec_delete_site` | confirm, **siteId** |
| `fennec_delete_template` | confirm, **id** |
| `fennec_delete_view` | confirm, **viewId** |
| `fennec_describe_configuration` | none |
| `fennec_describe_instance` | none |
| `fennec_describe_paper_template` | **templateId** |
| `fennec_disconnect_google` | confirm |
| `fennec_disconnect_microsoft` | confirm |
| `fennec_dismiss_campaign_prospect` | **category**, **prospectId**, reason |
| `fennec_dismiss_task` | **taskId** |
| `fennec_disqualify_lead` | discoveryHappenedAt, **leadId**, reason, reasonCode |
| `fennec_disqualify_partner_lead` | confirm, **partnerLeadId**, reason |
| `fennec_document_view_outcomes` | days |
| `fennec_download_document` | **versionId** |
| `fennec_download_partner_agreement` | **partnerId** |
| `fennec_download_proposal_file` | **proposalId** |
| `fennec_download_quote_pdf` | **quoteId** |
| `fennec_download_signed_document` | **activityId** |
| `fennec_duplicate_pipeline` | **name**, **pipelineId** |
| `fennec_enrich_company` | **companyId** |
| `fennec_enrich_contact` | **contactId** |
| `fennec_expand_bundle` | **bundleId**, **priceListId** |
| `fennec_export_configuration` | none |
| `fennec_export_records` | filters, **object** |
| `fennec_fill_contact_photos` | none |
| `fennec_find_contact_by_phone` | **phone** |
| `fennec_find_record_from_source` | **id**, **source** |
| `fennec_forecast_by_month` | monthsBack, monthsForward |
| `fennec_forecast_error` | fromMonth, toMonth |
| `fennec_funnel_for_pipeline` | periodDays, pipelineSlug |
| `fennec_get_activity` | **id** |
| `fennec_get_call` | **callId** |
| `fennec_get_call_recording` | **callId** |
| `fennec_get_campaign` | campaignId |
| `fennec_get_campaign_prospect` | **prospectId** |
| `fennec_get_company` | **id** |
| `fennec_get_company_brand_kit` | companyId, domain |
| `fennec_get_contact` | **id** |
| `fennec_get_copilot_thread` | **threadId** |
| `fennec_get_dashboard` | **dashboardId**, filters, widgetIds, withData |
| `fennec_get_deal` | **id** |
| `fennec_get_deal_prediction` | **dealId** |
| `fennec_get_deal_signals` | **dealId** |
| `fennec_get_document` | **id**, limit, offset, version, versionId |
| `fennec_get_job` | **id** |
| `fennec_get_lead` | **id** |
| `fennec_get_mailbox_connection` | none |
| `fennec_get_mailbox_signals` | contactId, dealId, leadId, **provider** |
| `fennec_get_my_account` | none |
| `fennec_get_notification_preferences` | none |
| `fennec_get_overview_layout` | none |
| `fennec_get_partner` | **id** |
| `fennec_get_partner_lead` | **id** |
| `fennec_get_partner_summary` | **partnerId** |
| `fennec_get_quote` | **quoteId** |
| `fennec_get_sidebar_layout` | none |
| `fennec_get_task` | **taskId** |
| `fennec_get_update_status` | none |
| `fennec_import_companies` | **csv**, dryRun, mapping |
| `fennec_import_contacts` | **csv**, dryRun, mapping |
| `fennec_import_deals` | **csv**, dryRun, mapping, values |
| `fennec_import_leads` | **csv**, onDuplicate |
| `fennec_import_notes` | **csv**, dryRun, mapping |
| `fennec_import_partner_leads` | **csv**, dryRun, mapping |
| `fennec_import_partners` | **csv**, dryRun, mapping |
| `fennec_import_products` | **csv**, dryRun, mapping, priceListId |
| `fennec_import_tasks` | **csv**, dryRun, mapping |
| `fennec_invite_member` | **email**, role |
| `fennec_invite_partner_to_portal` | **email**, **name**, **partnerId** |
| `fennec_lead_decisions` | from, periodDays, to |
| `fennec_lead_stage_history` | **leadId**, limit |
| `fennec_leads_funnel` | from, periodDays, to |
| `fennec_leads_trend` | weeks |
| `fennec_list_activity` | action, actorUserId, entityType, from, limit, offset, scope, to |
| `fennec_list_automations` | none |
| `fennec_list_brands` | none |
| `fennec_list_bundles` | includeInactive, limit, offset, query |
| `fennec_list_campaign_prospects` | campaignId, limit, offset, ownerId, query, status |
| `fennec_list_campaigns` | none |
| `fennec_list_companies` | dateField, dateFrom, dateTo, dir, fields, hasOpenDeals, limit, offset, query, sort |
| `fennec_list_contacts` | archivedOnly, companyId, dateField, dateFrom, dateTo, fields, hasOpenDeals, includeArchived, language, limit, offset, people, query, source |
| `fennec_list_copilot_threads` | none |
| `fennec_list_dashboard_templates` | none |
| `fennec_list_dashboards` | none |
| `fennec_list_deal_paper` | dealId, kind, limit, offset, status |
| `fennec_list_deal_predictions` | **dealId**, limit |
| `fennec_list_deals` | dateField, dateFrom, dateTo, fields, includeClosed, includeDiscovery, limit, offset, ownerId, partnerId, pipelineSlug, query, source, stageSlug, status, unconfirmedReferral |
| `fennec_list_decisions` | companyId, dealId, includeSuperseded, limit, offset, scope, topic |
| `fennec_list_document_views` | days, dealId, limit, offset |
| `fennec_list_documents` | audience, companyId, confidential, dealId, includeRetired, kind, limit, offset, status, updatedSince |
| `fennec_list_duplicate_companies` | limit, offset |
| `fennec_list_favourites` | none |
| `fennec_list_fields` | object, withUsage |
| `fennec_list_jobs` | limit, offset, status |
| `fennec_list_lead_meetings` | **leadId** |
| `fennec_list_lead_stages` | none |
| `fennec_list_leads` | dateField, dateFrom, dateTo, fields, inventoryStage, leadSource, limit, offset, ownerId, partnerId, query, realOnly, region, source, stageReached, status |
| `fennec_list_lost_deals` | dueNow, limit, lostMonth, offset, ownerId, pipelineSlug, query, reason, winback, withinDays |
| `fennec_list_mailbox_events` | contactId, dealId, leadId, **provider** |
| `fennec_list_mailbox_messages` | contactId, dealId, leadId, **provider**, query, skip |
| `fennec_list_meetings` | from, includeTranscript, limit, linked, offset, periodDays, platform, query, to |
| `fennec_list_milestone_steps` | pipelineId |
| `fennec_list_milestones` | companyId, dealId, leadId |
| `fennec_list_my_mcp_keys` | none |
| `fennec_list_my_notifications` | limit, unreadOnly |
| `fennec_list_notification_rules` | none |
| `fennec_list_paper_kinds` | pipelineId |
| `fennec_list_partner_leads` | fields, kind, limit, needsNextStep, offset, ownerId, query, region, status |
| `fennec_list_partner_payouts` | dealId, from, limit, offset, partnerId, to |
| `fennec_list_partner_portal_accounts` | **partnerId** |
| `fennec_list_partners` | fields, limit, offset, ownerId, query, status |
| `fennec_list_pending_invites` | none |
| `fennec_list_picklists` | list |
| `fennec_list_pipelines` | none |
| `fennec_list_price_lists` | includeInactive |
| `fennec_list_priced_products` | limit, offset, **priceListId**, query |
| `fennec_list_products` | includeInactive, limit, offset, query |
| `fennec_list_quotes` | **dealId**, limit, offset |
| `fennec_list_recent_calls` | direction, from, includeTranscript, limit, offset, outcome, ownerId, periodDays, query, to |
| `fennec_list_saved_views` | list |
| `fennec_list_sequences` | none |
| `fennec_list_settings` | keys |
| `fennec_list_sites` | companyId, limit, offset, query |
| `fennec_list_stage_proposals` | dealId, limit, offset, status |
| `fennec_list_synced_emails` | check |
| `fennec_list_targets` | ownerId, period, periodStart, scope |
| `fennec_list_tasks` | contactId, dealId, dueAfter, dueBefore, followupsOnly, kind, limit, offset, overdue, ownerId, status |
| `fennec_list_team_roles` | none |
| `fennec_list_templates` | activeOnly, brandId, includeBody |
| `fennec_list_users` | none |
| `fennec_list_webhook_deliveries` | limit, offset, source, status |
| `fennec_log_mailbox_message` | contactId, dealId, leadId, **messageId**, **provider** |
| `fennec_log_outreach` | **channel**, direction, **leadId**, note, occurredAt, outcome |
| `fennec_lookup_by_linkedin` | **url** |
| `fennec_lusha_credit_usage` | none |
| `fennec_lusha_person_lookup` | companyDomain, companyName, email, firstName, importIfReady, jobTitle, lastName, linkedinUrl, name |
| `fennec_mark_document_sent` | **channel**, contactId, email, sentAt, **versionId** |
| `fennec_mark_my_notifications_read` | ids |
| `fennec_mark_opportunity_milestone` | **dealId**, **happenedAt**, **step** |
| `fennec_meeting_stats` | drill, from, leadSource, ownerId, preset, to |
| `fennec_merge_companies` | confirm, **keepId**, **mergeIds** |
| `fennec_merge_picklist_option` | confirm, **into**, **list**, **value** |
| `fennec_missed_callers` | limit, offset, periodDays |
| `fennec_move_deal_stage` | agreedStartAt, **dealId**, earlierMoveWasMistake, lostReason, **toStageId** |
| `fennec_move_deals_stage` | **dealIds**, lostReason, **toStageId** |
| `fennec_move_documents_to_library` | none |
| `fennec_move_stage` | after, direction, **pipeline**, **stageSlug** |
| `fennec_my_week` | none |
| `fennec_outbound_agent_posts` | companyId, kinds, leadId, limit, query, since, ts, until |
| `fennec_outreach_activity` | from, ownerId, periodDays, to |
| `fennec_outreach_to_pipeline` | country, from, groupBy, leadSources, ownerIds, preset, to |
| `fennec_period_report` | from, ownerId, periodDays, to, **view** |
| `fennec_pin_view` | pinned, **viewId** |
| `fennec_pipeline_by_stage` | pipelineId, pipelineSlug |
| `fennec_pipeline_forecast_comparison` | pipelineSlug |
| `fennec_predicted_close_variance` | limit, minDays |
| `fennec_prediction_accuracy` | periodDays |
| `fennec_prepare_deal_paper` | **dealId**, **kind** |
| `fennec_preview_paper_subject` | **dealId**, **kind** |
| `fennec_prospect_import` | **contactIds**, customFields, onlyIfReady, **requestId** |
| `fennec_prospect_search` | companyDomains, companySizes, departments, industries, jobTitles, locations, page, seniority |
| `fennec_push_reach` | none |
| `fennec_qualify_lead` | currency, customFields, dealId, expectedClose, **leadId**, newOpportunity, ownerId, pipelineId, stageId, title, value, withLeadIds |
| `fennec_recompute_deal_prediction` | **dealId** |
| `fennec_record_decision` | companyId, dealId, decidedAt, **decidedBy**, **decision**, reason, scope, source, supersedes, topics |
| `fennec_record_partner_payout` | **amountCentimes**, **dealId**, notes, **paidOn**, reference |
| `fennec_refresh_company_brand_kit` | **companyId**, includeContactPhotos |
| `fennec_refresh_contact_photo` | **contactId** |
| `fennec_relink_calls` | run |
| `fennec_remove_bundle_item` | **bundleId**, confirm, **productId** |
| `fennec_remove_company_alias` | **alias**, **companyId**, confirm |
| `fennec_remove_deal_contact` | confirm, **contactId**, **dealId** |
| `fennec_remove_lead_meeting` | confirm, **meetingId** |
| `fennec_remove_partner_agreement_file` | confirm, **partnerId** |
| `fennec_remove_price` | confirm, **priceListId**, **productId** |
| `fennec_remove_quote_line` | confirm, **lineId** |
| `fennec_remove_site_contact` | confirm, **contactId**, **siteId** |
| `fennec_remove_stage` | confirm, **pipeline**, **stageSlug** |
| `fennec_rename_pipeline` | **name**, **pipelineId** |
| `fennec_rename_stage` | **name**, **stageId** |
| `fennec_reopen_lead` | **leadId**, **reason**, to |
| `fennec_reopen_task` | **taskId** |
| `fennec_report_bug` | **description**, **kind**, pageUrl, route, **severity** |
| `fennec_resolve_stage_proposal` | agreedStartDate, **decision**, **proposalId** |
| `fennec_responsiveness` | from, periodDays, to |
| `fennec_restore_task` | **taskId** |
| `fennec_retract_synced_emails` | confirm, **ledgerIds** |
| `fennec_retry_job` | **id** |
| `fennec_revenue_kpis` | periodDays |
| `fennec_revoke_invite` | confirm, **inviteId** |
| `fennec_revoke_mcp_key` | confirm, **keyId** |
| `fennec_riskiest_deals` | limit |
| `fennec_run_report` | **query**, records |
| `fennec_sales_cycle_times` | from, periodDays, to |
| `fennec_sales_funnel` | compare, drill, from, leadSource, ownerId, preset, startStep, to |
| `fennec_sales_overview` | drill, from, leadSource, limit, mode, offset, ownerId, part, periodDays, pipeline, region, stage, to |
| `fennec_save_campaign` | **campaign**, campaignId |
| `fennec_save_view` | board, list, name, position, query, viewId, visibility |
| `fennec_search_records` | limit, **query** |
| `fennec_send_agent_feedback` | **leadId**, **text** |
| `fennec_send_deal_paper` | **dealId**, **kind** |
| `fennec_send_rebook_email` | **taskId** |
| `fennec_set_automation_enabled` | **enabled**, **id** |
| `fennec_set_bundle_item` | **bundleId**, position, **productId**, **quantity** |
| `fennec_set_call_target` | **calls**, ownerId, **period** |
| `fennec_set_campaign_signal_packs` | acceptAs, **campaignId**, signalPacks |
| `fennec_set_deal_paper_subject` | **dealId**, **kind**, **subject** |
| `fennec_set_default_dashboard` | **dashboardId**, scope |
| `fennec_set_document_status` | **documentId**, **status**, versionId |
| `fennec_set_favourite` | favourite, position, **recordId** |
| `fennec_set_lead_stage` | add, after, archived, converts, **key**, label, moveTo, onBoard, pipeline |
| `fennec_set_list_columns` | **list**, off, order, reset, widths |
| `fennec_set_meeting_outcome` | comeBackAt, confirm, **meetingId**, movedBy, newBookedAt, newScheduledAt, nextStep, **outcome**, reason, reasonCode |
| `fennec_set_milestone_step` | add, after, archived, **key**, label, **pipelineId**, role |
| `fennec_set_my_alerts` | newLeads |
| `fennec_set_my_cloudtalk_agent` | **agentId** |
| `fennec_set_notification_preferences` | choices, digest, inbox |
| `fennec_set_notification_rule` | audience, enabled, escalateAt, **event**, windowDays |
| `fennec_set_overview_layout` | cards, off, order, reset, scope, widgets |
| `fennec_set_paper_kind` | add, after, archived, closesDeal, **key**, label, **pipelineId**, templateId |
| `fennec_set_partner_attribution` | **entity**, **entityId**, **partnerId** |
| `fennec_set_picklist_option` | add, after, archived, cumulative, dialerWords, isDefault, label, **list**, minHeadcount, offeredAt, role, tone, **value**, voicemailWords |
| `fennec_set_portal_account_disabled` | confirm, **disabled**, **partnerUserId** |
| `fennec_set_price` | **priceListId**, **productId**, **unitPrice** |
| `fennec_set_record_layout` | **object**, off, order, reset, scope, tabs |
| `fennec_set_referral_revenue_start` | **date**, **dealId** |
| `fennec_set_setting` | **key**, **value** |
| `fennec_set_sidebar_layout` | off, order, reset, teamOff |
| `fennec_set_stage_probability` | **probability**, **stageId** |
| `fennec_set_target` | currency, measure, ownerId, **period**, periodStart, targetValue, targetValueCentimes |
| `fennec_set_test_record` | **id**, **isTest**, **kind** |
| `fennec_set_user_disabled` | confirm, **disabled**, **userId** |
| `fennec_set_user_role` | **role**, **userId** |
| `fennec_set_user_sees_team` | **seesTeam**, **userId** |
| `fennec_signature_to_kickoff` | days, from, to |
| `fennec_source_breakdown` | by, from, periodDays, to |
| `fennec_start_call` | **contactId**, field, number |
| `fennec_target_progress` | **period**, periodStart |
| `fennec_team_narrative` | none |
| `fennec_timeline` | before, companyId, contactId, dealId, limit |
| `fennec_top_of_funnel` | from, leadSource, ownerId, periodDays, source, to, vertical |
| `fennec_unarchive_contact` | **contactId** |
| `fennec_update_activity` | **activityId**, **body** |
| `fennec_update_automation` | **actions**, brandId, conditions, enabled, **id**, **name**, **trigger** |
| `fennec_update_brand` | **brandId**, fromEmail, fromName, logoUrl, name, signatoryEmail, signatoryName, signatoryTitle |
| `fennec_update_bundle` | active, **bundleId**, description, name |
| `fennec_update_call` | **callId**, notes, outcome |
| `fennec_update_company` | accountOwnerId, companySize, customFields, **id**, linkedinUrl, location, name, notes, phone, vertical, website |
| `fennec_update_contact` | companyName, customFields, directPhone, doNotCall, email, firstName, hqPhone, **id**, jobTitle, lastName, linkedinUrl, location, notes, phone, preferredLanguage |
| `fennec_update_custom_field` | after, archived, **entity**, inList, **key**, label, option |
| `fennec_update_dashboard` | **dashboardId**, filters, name, tabs, **version**, visibility, widgets |
| `fennec_update_deal` | agreedStartAt, companyId, currency, customFields, **dealId**, expectedClose, location, ownerId, title, value |
| `fennec_update_deal_winback` | competitor, **dealId**, detailedExplanation, lostReason, objections, previousProposal, suggestedWinbackDate, whatWouldChange |
| `fennec_update_document` | audience, confidential, dealId, **documentId**, kind, source, title |
| `fennec_update_lead` | companySize, customFields, directPhone, email, hqPhone, **id**, leadSource, location, name, phone, vertical |
| `fennec_update_partner` | agreementNotes, agreementSigned, agreementSignedAt, agreementUrl, commissionFixedAmount, commissionFixedCurrency, commissionKind, commissionPct, customFields, **id**, kind, location, name, notes, ownerId, partnershipNature, paymentNotes, paymentReference, startDate, status |
| `fennec_update_partner_lead` | customFields, kind, location, ownerId, **partnerLeadId**, partnershipNature |
| `fennec_update_price_list` | active, department, isDefault, name, **priceListId** |
| `fennec_update_product` | active, description, name, **productId**, sku, unit |
| `fennec_update_quote` | discountPct, name, notes, quoteDate, **quoteId**, status, taxPct |
| `fennec_update_quote_line` | description, discountPct, **lineId**, quantity, taxPct, unit, unitPrice |
| `fennec_update_sequence` | description, **id**, isActive, name, steps |
| `fennec_update_site` | address, location, name, **siteId** |
| `fennec_update_stage` | color, needsCompany, role, rottingDays, **stageId** |
| `fennec_update_task` | body, dueAt, ownerId, **taskId**, title |
| `fennec_update_template` | bodyHtml, **id**, isActive, name, subject |
| `fennec_upload_partner_agreement` | contentType, **fileBase64**, **fileName**, **partnerId** |
| `fennec_upload_proposal` | contentType, **dealId**, fileBase64, fileName, **name**, notes, proposalDate, status, value |
| `fennec_void_milestone` | confirm, **milestoneId**, **reason** |
