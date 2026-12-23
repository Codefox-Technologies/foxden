---
title: Cape agent tools
type: reference
generated: products/cape/lib/mcp/mcp-contract.json
order: 10
---

# Cape agent tools

This page is generated from the code. To change it, change the code it is read from.

These are the tools Cape offers to AI agents. An agent reaches them through the Foxden gateway, under the names below. Parameters in bold are required. An agent sees only the tools its person's level in Cape allows: the **Who** column names the level each needs. A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).

| Tool | Parameters | Who |
| --- | --- | --- |
| `cape_acknowledge_alert` | **eventId** | Team lead |
| `cape_add_do_not_call` | **number**, reason | Can manage |
| `cape_add_existing_customer` | clientId, **number**, **reference** | Can manage |
| `cape_add_fennec_lead` | **interactionId**, name | Can use |
| `cape_add_never_send_number` | **e164**, reason | Can manage |
| `cape_add_transfer_destination` | **e164**, **label**, maxMinutes | Can manage |
| `cape_archive_call_list` | **confirm**, **listId** | Can manage |
| `cape_archive_contact` | **confirm**, **contactId** | Team lead |
| `cape_assign_waiting_caller` | **userId**, **visitId** | Team lead |
| `cape_attach_provider_number` | clientId, copyFromId, move, **phoneNumberId**, prepare | Can manage |
| `cape_attach_twilio_number` | clientId, copyFromId, move, prepare, **sid** | Can manage |
| `cape_claim_worklist_item` | **itemId** | Can use |
| `cape_come_back_from_away` | none | Can use |
| `cape_complete_callback` | **callbackId** | Can use |
| `cape_complete_worklist_item` | **itemId**, note | Can use |
| `cape_control_power_run` | **action** | Can use |
| `cape_create_campaign` | caps, **clientId**, dialMode, **name**, numberId, outcomeSetId, powerGapSeconds, **purpose**, retryRules, ringSeconds, windowProfile | Can manage |
| `cape_create_contact` | clientId, company, email, **name**, notes, **numbers** | Can use |
| `cape_create_outcome_set` | definition, fromSetId, **name** | Can manage |
| `cape_create_prompt` | **name**, source, **text**, voice | Can manage |
| `cape_create_provider_resource` | **key**, prepare | Can manage |
| `cape_decline_offer` | **interactionId** | Can use |
| `cape_delete_hours_day` | **confirm**, **dayId** | Can manage |
| `cape_delete_prompt` | **confirm**, **promptId** | Can manage |
| `cape_end_supervision` | **supervisionId** | Team lead |
| `cape_export_report_csv` | agent, campaign, from, line, queue, range, section, to | Can manage |
| `cape_find_contacts_by_number` | clientId, **numbers** | Can use |
| `cape_finish_consult` | **action**, **consultId** | Can use |
| `cape_force_agent_offline` | **confirm**, **reason**, **userId** | Team lead |
| `cape_get_access_log` | before, limit | Can manage |
| `cape_get_ai_policy` | none | Can manage |
| `cape_get_call` | **interactionId** | Can use |
| `cape_get_call_consent` | **interactionId** | Can use |
| `cape_get_call_fennec_contact` | **interactionId** | Can use |
| `cape_get_call_list` | **listId** | Can manage |
| `cape_get_call_list_rejected_csv` | **listId** | Can manage |
| `cape_get_call_list_rows` | filter, **listId**, page, reason | Can manage |
| `cape_get_call_outcome_set` | **interactionId** | Can use |
| `cape_get_call_transcript` | **interactionId** | Can use |
| `cape_get_callback_time_zone` | **interactionId** | Can use |
| `cape_get_caller_history` | **interactionId** | Can use |
| `cape_get_calling_settings` | none | Can manage |
| `cape_get_campaign` | **campaignId** | Can manage |
| `cape_get_console_status` | interactionId, wrapup | Can use |
| `cape_get_contact` | **contactId** | Can use |
| `cape_get_dial_basis` | clientId, fromNumberId, **to** | Can use |
| `cape_get_fennec_contact` | contact, **to** | Can use |
| `cape_get_fennec_link` | none | Can manage |
| `cape_get_hours` | none | Can manage |
| `cape_get_monitoring_notices` | none | Can manage |
| `cape_get_my_supervision` | none | Team lead |
| `cape_get_number_routes` | none | Can manage |
| `cape_get_offer_caller_history` | **interactionId** | Can use |
| `cape_get_outbound_status` | none | Can manage |
| `cape_get_outcome_set` | **outcomeSetId** | Can manage |
| `cape_get_placed_call` | **requestId** | Can use |
| `cape_get_power_dialing` | none | Can use |
| `cape_get_preview_card` | none | Can use |
| `cape_get_provider` | prepare | Can manage |
| `cape_get_provider_health` | fresh, prepare | Can manage |
| `cape_get_provider_inventory` | prepare | Can manage |
| `cape_get_provider_switch` | preview | Can manage |
| `cape_get_queue` | none | Can manage |
| `cape_get_recording_audio` | **segmentId** | Can use |
| `cape_get_recording_policy` | none | Can manage |
| `cape_get_recording_waveform` | buckets, **segmentId** | Can use |
| `cape_get_report` | agent, campaign, from, line, person, queue, range, section, to | Can use |
| `cape_get_twilio_fallback` | hangupBinUrl | Can manage |
| `cape_get_twilio_health` | fresh, prepare | Can manage |
| `cape_hang_up_call` | **confirm**, **interactionId** | Can use |
| `cape_hold_call` | **hold**, **interactionId** | Can use |
| `cape_invite_user` | **email**, **role** | Can manage |
| `cape_leave_call` | **interactionId** | Can use |
| `cape_list_ai_jobs` | status | Can manage |
| `cape_list_alerts` | none | Team lead |
| `cape_list_call_lists` | none | Can manage |
| `cape_list_calls` | agent, direction, from, limit, note, outcome, page, period, query, recording, to, voicemail | Can use |
| `cape_list_campaign_leads` | **campaignId**, page, state | Can manage |
| `cape_list_campaigns` | none | Can manage |
| `cape_list_contacts` | archived, page, query | Can use |
| `cape_list_do_not_call` | removed | Can manage |
| `cape_list_my_callbacks` | state | Can use |
| `cape_list_my_lines` | none | Can use |
| `cape_list_my_offers` | none | Can use |
| `cape_list_never_send_numbers` | none | Can manage |
| `cape_list_number_orders` | none | Can manage |
| `cape_list_numbers` | none | Can manage |
| `cape_list_outcome_sets` | none | Can manage |
| `cape_list_prompts` | none | Can manage |
| `cape_list_provider_numbers` | prepare | Can manage |
| `cape_list_provider_resources` | prepare | Can manage |
| `cape_list_team_agents` | none | Team lead |
| `cape_list_team_callbacks` | none | Team lead |
| `cape_list_transfer_destinations` | none | Can manage |
| `cape_list_transfer_targets` | none | Can use |
| `cape_list_twilio_numbers` | prepare | Can manage |
| `cape_list_unresolved_executions` | disposition, limit | Can manage |
| `cape_list_users` | none | Can manage |
| `cape_list_waiting_callers` | none | Team lead |
| `cape_list_worklist` | state | Can use |
| `cape_map_call_list` | **clientId**, **dedupe**, **importCustomers**, **listId**, **mapping**, numberId, **purpose**, salesBasis, saveTemplate | Can manage |
| `cape_offer_contacts_to_fennec` | none | Can manage |
| `cape_order_number` | clientId, **confirm**, **country**, **currency**, **e164**, **monthlyCost**, **upfrontCost** | Can manage |
| `cape_place_call` | fennecContactId, fromNumberId, **purpose**, **to** | Can use |
| `cape_preview_prompt` | **text**, **voice** | Can manage |
| `cape_raise_provider_daily_limit` | prepare | Can manage |
| `cape_reassign_callbacks` | **ids**, **to** | Team lead |
| `cape_record_call_consent` | **interactionId**, **outcome** | Can use |
| `cape_reissue_invite` | **confirm**, **userId** | Can manage |
| `cape_release_recording_from_review` | **reason**, **segmentId** | Can manage |
| `cape_release_worklist_item` | **itemId** | Can use |
| `cape_remove_do_not_call` | **confirm**, **id**, reason | Can manage |
| `cape_remove_never_send_number` | **confirm**, **entryId** | Can manage |
| `cape_remove_transfer_destination` | **confirm**, **destinationId** | Can manage |
| `cape_repair_calling_rule` | **action**, **before**, **driver**, **key**, **value** | Can manage |
| `cape_repair_provider_resource` | **key**, prepare | Can manage |
| `cape_reschedule_callback` | **callbackId**, **dueAt**, requested | Can use |
| `cape_resend_fennec_delivery` | **deliveryId** | Can manage |
| `cape_reset_agent_away` | **userId** | Team lead |
| `cape_restore_contact` | **contactId** | Team lead |
| `cape_retry_ai_job` | **jobId** | Can manage |
| `cape_route_idle_number` | **destinationId**, **id** | Can manage |
| `cape_save_provider_account` | accountSid, apiKey, connectionId, prepare, **publicKey**, texmlAppId | Can manage |
| `cape_search_numbers_to_buy` | areaCode, **country** | Can manage |
| `cape_set_ai_policy` | confirmRedactOff, **redact**, summarise, **transcribe**, vocabulary | Can manage |
| `cape_set_campaign_lists` | **campaignId**, **listIds**, **version** | Can manage |
| `cape_set_campaign_state` | **campaignId**, **confirm**, **to**, **version** | Can manage |
| `cape_set_client_outbound_limits` | **budgetUsdPerDay**, **clientId**, **dialsPerDay**, **liveCalls** | Can manage |
| `cape_set_fennec_link` | **clientId**, **enabled**, **orgId** | Can manage |
| `cape_set_hours` | holidaySet, timeZone, weekly | Can manage |
| `cape_set_hours_day` | **date**, **kind**, reason | Can manage |
| `cape_set_monitoring_notice` | **clientId**, confirmation, **notice** | Can manage |
| `cape_set_own_sales_calls` | clientId, **reason**, **state** | Can manage |
| `cape_set_provider_daily_cap` | **usdPerDay** | Can manage |
| `cape_set_provider_profile_bounds` | **concurrentCalls**, **countries**, **dailySpendLimitUsd**, **maxDestinationRate** | Can manage |
| `cape_set_recording_pause` | **action**, **interactionId** | Can use |
| `cape_set_recording_policy` | **confirm**, notice, noticeText, pauseLimitSeconds, **recordCalls**, **retentionDays** | Can manage |
| `cape_set_supervision_mode` | **mode**, **supervisionId** | Team lead |
| `cape_set_twilio_fallback` | hangupBinUrl, **url** | Can manage |
| `cape_set_waiting_caller_priority` | **priority**, **visitId** | Team lead |
| `cape_skip_preview_lead` | **leadId** | Can use |
| `cape_skip_wrap_up` | **interactionId** | Can use |
| `cape_start_consult` | **interactionId**, note, **target** | Can use |
| `cape_switch_provider` | **confirm**, recover, **revision**, **to** | Can manage |
| `cape_take_next_preview_lead` | listId | Can use |
| `cape_take_waiting_caller` | **visitId** | Team lead |
| `cape_test_fennec_link` | **clientId** | Can manage |
| `cape_transfer_call` | **confirm**, **interactionId**, note, **target** | Can use |
| `cape_update_calling_settings` | anyNumber, countries, dailyBudget, defaultNumberId, homeCountry, maxCallMinutes, outcomeSetId, purposes, specialRateNumbers | Can manage |
| `cape_update_campaign` | **campaignId**, caps, dialMode, name, numberId, outcomeSetId, powerGapSeconds, purpose, retryRules, ringSeconds, **version**, windowProfile | Can manage |
| `cape_update_campaign_lead` | callerNumberId, **campaignId**, **leadId**, release | Can manage |
| `cape_update_contact` | company, **contactId**, email, name, notes, numbers | Can use |
| `cape_update_number` | aiEnabled, callerIntro, greeting, label, menuSettings, menuTemplate, **numberId**, prompts, recordCalls | Can manage |
| `cape_update_outcome_set` | archived, definition, name, **outcomeSetId**, **version** | Can manage |
| `cape_update_prompt` | name, **promptId**, source, text, voice | Can manage |
| `cape_update_queue` | aiEnabled, maxWaitSeconds, wrapupSeconds | Can manage |
| `cape_update_transfer_destination` | **destinationId**, label, maxMinutes | Can manage |
| `cape_update_user` | active, **confirm**, role, **userId** | Can manage |
| `cape_upload_call_list` | **csv**, fileName, listName | Can manage |
| `cape_upload_prompt_audio` | **audioBase64**, **promptId** | Can manage |
| `cape_verify_provider_account` | accountSid, apiKey, prepare, **publicKey** | Can manage |
| `cape_whoami` | none | Can use |
| `cape_wrap_up_call` | ai, callback, **interactionId**, markDone, note, optOut, **outcome**, outcomeSetId, outcomeSetVersion | Can use |
