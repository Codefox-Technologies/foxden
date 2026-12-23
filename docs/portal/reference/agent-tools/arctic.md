---
title: Arctic agent tools
type: reference
generated: products/arctic/lib/mcp-contract.json
order: 10
---

# Arctic agent tools

This page is generated from the code. To change it, change the code it is read from.

These are the tools Arctic offers to AI agents. An agent reaches them through the Foxden gateway, under the names below. Parameters in bold are required. A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).

| Tool | Parameters |
| --- | --- |
| `arctic_add_event` | description, guests, location, minutes, **start**, **title**, video |
| `arctic_ask_meeting` | history, **meeting_id**, **question** |
| `arctic_cancel_booking` | **booking_id** |
| `arctic_cancel_event` | **event_id**, message |
| `arctic_change_event` | **event_id**, location, minutes, start, title |
| `arctic_connect_calendar` | **provider**, purpose |
| `arctic_create_booking_link` | active, buffer_min, crm_lead, description, duration_min, horizon_days, hours, notice_min, slug, time_zone, **title** |
| `arctic_create_meeting_link` | expires_at, **meeting_id**, rotate |
| `arctic_delete_booking_link` | **booking_link_id** |
| `arctic_delete_meeting` | **meeting_id** |
| `arctic_disconnect_calendar` | **provider** |
| `arctic_dispatch_meeting_bot` | title, **url**, visibility |
| `arctic_download_recording` | **meeting_id**, recording_id |
| `arctic_enhance_meeting` | force, **meeting_id**, template_id |
| `arctic_find_free_time` | from, hours, minutes, **time_zone**, to |
| `arctic_find_person` | cursor, limit, **query** |
| `arctic_get_action_items` | assignee, from, include_done, limit, offset, to |
| `arctic_get_attendance` | **meeting_id** |
| `arctic_get_fleet_health` | none |
| `arctic_get_glossary` | meeting_id |
| `arctic_get_meeting` | include_transcript, **meeting_id**, transcript_page |
| `arctic_get_notetaker_accounts` | none |
| `arctic_get_settings` | none |
| `arctic_get_transcript_corrections` | **meeting_id** |
| `arctic_list_booking_links` | none |
| `arctic_list_colleagues` | none |
| `arctic_list_meetings` | from, limit, offset, status, to |
| `arctic_list_my_events` | from, guest, limit, to |
| `arctic_list_recording_imports` | none |
| `arctic_remove_meeting_part` | field, index, item_id, line, **meeting_id**, segment_ids, **target**, text |
| `arctic_retry_meeting_bot` | **meeting_id**, passcode |
| `arctic_retry_recording_import` | **meeting_id** |
| `arctic_review_glossary_suggestion` | **action**, note, sounds_like, **suggestion_id**, term |
| `arctic_revoke_meeting_link` | **meeting_id** |
| `arctic_search_meetings` | cursor, from, limit, person, platform, query, scope, to, topic, visibility |
| `arctic_set_action_item_done` | **done**, **index**, item_id, **meeting_id** |
| `arctic_set_glossary` | **entries** |
| `arctic_set_install_config` | **key**, **value** |
| `arctic_set_meeting_recording` | **meeting_id**, **recording** |
| `arctic_set_my_calendar_rules` | auto_join_rule, auto_share_rule |
| `arctic_set_notetaker` | bot_name, picture, picture_mime_type |
| `arctic_set_notification_preferences` | digest, inbox, recap_email, recap_email_invitees |
| `arctic_set_sharing_default` | **default_sharing** |
| `arctic_sign_in_notetaker_account` | account, **action**, allow_member, email |
| `arctic_stop_meeting_bot` | **meeting_id** |
| `arctic_sync_calendar_now` | none |
| `arctic_transcribe_meeting_in_arabic` | **meeting_id** |
| `arctic_undo_transcript_correction` | **correction_id**, **meeting_id** |
| `arctic_update_booking_link` | active, **booking_link_id**, buffer_min, crm_lead, description, duration_min, horizon_days, hours, notice_min, slug, time_zone, title |
| `arctic_update_meeting` | archived, auto_join, invited_attendees, **meeting_id**, shared_with, speaker_names, title, visibility |
| `arctic_upload_recording` | attendees, file, **file_name**, language, last_modified, mime_type, size_bytes, started_at, title, visibility |
