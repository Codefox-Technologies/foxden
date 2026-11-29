---
title: Arctic agent tools
type: reference
generated: products/arctic/lib/mcp-contract.json
order: 10
---

# Arctic agent tools

This page is generated from the code. To change it, change the code it is read from.

Arctic offers 85 tools to AI agents. An agent reaches them through the Foxden gateway, under the names below. Parameters in bold are required. A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).

| Tool | Parameters |
| --- | --- |
| `arctic_accept_glossary_suggestion` | note, sounds_like, **suggestion_id**, term |
| `arctic_apply_update` | **tag** |
| `arctic_ask_meeting` | history, **meeting_id**, **question** |
| `arctic_cancel_booking` | **booking_id** |
| `arctic_cancel_reminder` | **reminder_id** |
| `arctic_clear_notifications` | ids, **which** |
| `arctic_connect_calendar` | **provider**, purpose |
| `arctic_create_booking_link` | active, buffer_min, crm_lead, description, duration_min, horizon_days, hours, notice_min, slug, time_zone, **title** |
| `arctic_create_meeting_link` | expires_at, **meeting_id**, rotate |
| `arctic_delete_booking_link` | **booking_link_id** |
| `arctic_delete_meeting` | **meeting_id** |
| `arctic_disconnect_calendar` | **provider** |
| `arctic_disconnect_google_drive` | **provider** |
| `arctic_dismiss_glossary_suggestion` | **suggestion_id** |
| `arctic_dispatch_meeting_bot` | title, **url**, visibility |
| `arctic_download_brand_moment_preview` | **asset_id**, **meeting_id** |
| `arctic_download_recording` | **meeting_id**, recording_id |
| `arctic_email_meeting_notes` | include, **meeting_id**, message, **recipients** |
| `arctic_enhance_meeting` | force, **meeting_id**, template_id |
| `arctic_find_person` | cursor, limit, **query** |
| `arctic_get_action_items` | assignee, from, include_done, limit, offset, to |
| `arctic_get_activity_log` | before |
| `arctic_get_agent_assist` | **meeting_id** |
| `arctic_get_attendance` | **meeting_id** |
| `arctic_get_brand_moment` | **meeting_id** |
| `arctic_get_fleet_health` | none |
| `arctic_get_glossary` | meeting_id, term |
| `arctic_get_meeting` | include_transcript, **meeting_id**, transcript_page |
| `arctic_get_meeting_failures` | limit |
| `arctic_get_notetaker_accounts` | none |
| `arctic_get_person_photo` | **email** |
| `arctic_get_settings` | none |
| `arctic_get_setup_checklist` | none |
| `arctic_get_sidecar` | **meeting_id** |
| `arctic_get_transcript_corrections` | **meeting_id** |
| `arctic_get_updates_status` | none |
| `arctic_import_recordings` | attendees, file, file_name, mime_type, started_at, title, urls, visibility |
| `arctic_import_teammate_photos` | none |
| `arctic_invite_member` | **email**, role |
| `arctic_list_booking_links` | none |
| `arctic_list_calendar_events` | **from**, **to** |
| `arctic_list_colleagues` | none |
| `arctic_list_meetings` | from, limit, offset, source, status, to |
| `arctic_list_members` | none |
| `arctic_list_note_templates` | none |
| `arctic_list_notifications` | none |
| `arctic_list_recording_imports` | none |
| `arctic_list_reminders` | include_delivered, limit, offset |
| `arctic_mark_notifications_read` | ids |
| `arctic_operate_agent_assist` | call_type, card_action, card_id, **meeting_id**, **type** |
| `arctic_operate_brand_moment` | accent, **action**, domain, label, logo, **meeting_id** |
| `arctic_operate_sidecar` | action, command, insight_id, **meeting_id**, **type** |
| `arctic_preview_recording_import` | **urls** |
| `arctic_remind_in_meeting` | meeting_title_contains, **text** |
| `arctic_remove_meeting_part` | field, index, item_id, line, **meeting_id**, segment_ids, **target**, text |
| `arctic_rename_company` | **name** |
| `arctic_report_bug` | **description**, **kind**, page_url, screenshot, screenshot_mime_type, screenshot_name, **severity** |
| `arctic_restore_glossary_suggestion` | **suggestion_id** |
| `arctic_retry_meeting_bot` | **meeting_id**, passcode |
| `arctic_retry_recording_import` | **meeting_id** |
| `arctic_revoke_invitation` | **invite** |
| `arctic_revoke_meeting_link` | **meeting_id** |
| `arctic_scan_meetings_for_glossary` | none |
| `arctic_search_meetings` | cursor, from, limit, person, platform, query, scope, source, to, topic, visibility |
| `arctic_set_action_item_done` | **done**, **index**, item_id, **meeting_id** |
| `arctic_set_auto_update` | **enabled** |
| `arctic_set_glossary` | **entries** |
| `arctic_set_install_config` | **key**, **value** |
| `arctic_set_meeting_archived` | **archived**, **meeting_id** |
| `arctic_set_meeting_recording` | **meeting_id**, **recording** |
| `arctic_set_member_active` | **active**, **member** |
| `arctic_set_member_role` | **member**, **role** |
| `arctic_set_my_calendar_rules` | auto_join_rule, auto_share_rule |
| `arctic_set_notetaker` | bot_name, picture, picture_mime_type |
| `arctic_set_notification_preferences` | digest, inbox |
| `arctic_set_recap_email` | enabled, invitees |
| `arctic_set_sharing_default` | **default_sharing** |
| `arctic_set_workspace_branding` | byline, logo, logo_mime_type, product_name |
| `arctic_sign_in_notetaker_account` | account, **action**, allow_member, email |
| `arctic_stop_meeting_bot` | **meeting_id** |
| `arctic_sync_calendar_now` | none |
| `arctic_undo_transcript_correction` | **correction_id**, **meeting_id** |
| `arctic_update_booking_link` | active, **booking_link_id**, buffer_min, crm_lead, description, duration_min, horizon_days, hours, notice_min, slug, time_zone, title |
| `arctic_update_meeting` | auto_join, dismiss_share_nudge, invited_attendees, **meeting_id**, shared_with, speaker_names, title, visibility |
| `arctic_upload_recording` | attendees, **file_name**, last_modified, mime_type, **size_bytes**, started_at, title, visibility |
