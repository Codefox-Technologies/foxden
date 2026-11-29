---
title: Culpeo agent tools
type: reference
generated: products/communications/lib/mcp/mcp-contract.json
order: 10
---

# Culpeo agent tools

This page is generated from the code. To change it, change the code it is read from.

Culpeo offers 69 tools to AI agents. An agent reaches them through the Foxden gateway, under the names below. Parameters in bold are required. The 7 tools with `whatsapp` in their name are listed only while the WhatsApp connector is on (`COMMUNICATIONS_CONNECTORS` names `whatsapp`; it is off by default), so a new install offers 62. The tools with `slack` in their name are listed while the Slack connector is on, which it is by default. A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).

| Tool | Parameters |
| --- | --- |
| `culpeo_add_conversation_tag` | **id**, **tag** |
| `culpeo_add_fennec_lead` | **id** |
| `culpeo_apply_update` | **tag** |
| `culpeo_check_slack_channel` | **inboxId** |
| `culpeo_clear_notifications` | ids |
| `culpeo_create_inbox` | **name**, **slug** |
| `culpeo_discard_slack_delivery` | **id** |
| `culpeo_discard_whatsapp_delivery` | **expectedState**, **id** |
| `culpeo_disconnect_slack` | **expectedRevision** |
| `culpeo_disconnect_whatsapp` | **expectedRevision** |
| `culpeo_dismiss_ai_run` | **id** |
| `culpeo_download_attachment` | **id** |
| `culpeo_download_knowledge_original` | **id** |
| `culpeo_export_data` | none |
| `culpeo_get_ai_policy` | **id** |
| `culpeo_get_ai_run` | **id** |
| `culpeo_get_attachment` | **id** |
| `culpeo_get_conversation` | before, **id** |
| `culpeo_get_embed_settings` | **id** |
| `culpeo_get_export_summary` | none |
| `culpeo_get_fennec_person` | **id** |
| `culpeo_get_knowledge_source` | beforeVersion, **id** |
| `culpeo_get_knowledge_version` | **id**, offset |
| `culpeo_get_knowledge_version_original` | **id** |
| `culpeo_get_notification_preferences` | none |
| `culpeo_get_overview` | inboxId, period |
| `culpeo_get_people_overview` | none |
| `culpeo_get_slack_connection` | none |
| `culpeo_get_slack_inbox_settings` | **inboxId** |
| `culpeo_get_slack_manifest` | name, transport, **variant** |
| `culpeo_get_updates` | none |
| `culpeo_get_whatsapp_connection` | none |
| `culpeo_get_whatsapp_window` | **id** |
| `culpeo_get_workspace` | none |
| `culpeo_import_knowledge` | **audience**, **content**, expectedRevision, **filename**, **inboxId**, **mediaType**, sourceId, **title** |
| `culpeo_list_ai_runs` | **id** |
| `culpeo_list_assignees` | **inboxId** |
| `culpeo_list_conversations` | assigned, channel, cursor, handledBy, inboxId, needs, search, sort, status, tag, updatedWithin, waitingOver |
| `culpeo_list_inboxes` | none |
| `culpeo_list_knowledge` | cursor, inboxId |
| `culpeo_list_notifications` | none |
| `culpeo_list_slack_deliveries` | none |
| `culpeo_list_slack_usergroups` | none |
| `culpeo_list_slack_users` | none |
| `culpeo_list_staff` | none |
| `culpeo_list_tags` | inboxId |
| `culpeo_list_whatsapp_deliveries` | none |
| `culpeo_mark_notifications_read` | ids |
| `culpeo_publish_knowledge` | **effectiveFrom**, **effectiveUntil**, **expectedRevision**, **id**, **supersedesVersionId** |
| `culpeo_remove_conversation_tag` | **id**, **tag** |
| `culpeo_report_bug` | **description**, **kind**, pageUrl, route, **severity** |
| `culpeo_request_ai_run` | **expectedVersion**, **id**, **kind**, **requestId** |
| `culpeo_retry_slack_delivery` | **id** |
| `culpeo_retry_whatsapp_delivery` | **expectedState**, **id** |
| `culpeo_return_conversation_to_agent` | **expectedVersion**, **id** |
| `culpeo_search_knowledge` | **audience**, **inboxId**, **query** |
| `culpeo_search_knowledge_passages` | **query** |
| `culpeo_send_message` | aiRunId, attachments, **body**, **expectedVersion**, **id**, **kind**, **requestId** |
| `culpeo_set_ai_policy` | acknowledged, agentName, answerAfterHandoff, autoConversationGuard, autoDailyLimit, clarifyOnce, closerLine, conversational, **expectedRevision**, handoffMessage, **id**, **mode**, socialLine, socialReply, stillWaitingLine |
| `culpeo_set_embed_settings` | accent, allowedOrigins, copy, emailField, **expectedRevision**, greeting, **id**, introBody, introHeading, launcherPosition, markImage, resolvedLine, startLabel, title, waitingLine, workingLine |
| `culpeo_set_notification_preferences` | choices, digest, inbox |
| `culpeo_set_slack_inbox_settings` | channel, channelLabel, content, delivery, **expectedRevision**, **inboxId**, mention, mentionGroupId, mentionGroupLabel, mentionUserId, mentionUserLabel, openThreadsFor, threadReplies |
| `culpeo_set_staff_inbox_access` | **action**, **id**, **inboxId** |
| `culpeo_set_staff_role` | **id**, **role** |
| `culpeo_set_staff_status` | **active**, **id** |
| `culpeo_set_whatsapp_inbox` | **expectedRevision**, **inboxId** |
| `culpeo_update_conversation` | assigneeId, **expectedVersion**, **id**, status |
| `culpeo_update_inbox` | **id**, name, retired |
| `culpeo_withdraw_knowledge` | **expectedRevision**, **id** |
