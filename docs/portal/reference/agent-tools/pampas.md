---
title: Pampas agent tools
type: reference
generated: products/pampas/lib/mcp/mcp-contract.json
order: 10
---

# Pampas agent tools

This page is generated from the code. To change it, change the code it is read from.

Pampas offers 73 tools to AI agents. An agent reaches them through the Foxden gateway, under the names below. Parameters in bold are required. A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).

| Tool | Parameters |
| --- | --- |
| `pampas_accept_response` | **formId**, **responseId** |
| `pampas_add_recipients` | **authMode**, expiresAt, **formId**, **recipients**, singleUse |
| `pampas_apply_update` | **tag** |
| `pampas_attach_brief_to_fennec` | **formId**, **responseId** |
| `pampas_brief_response` | **formId**, refresh, **responseId** |
| `pampas_clear_captcha_keys` | none |
| `pampas_clear_notifications` | **confirm**, **notificationId** |
| `pampas_create_destination` | **config**, **formId** |
| `pampas_create_form` | definition, key, **name**, templateId, testMode |
| `pampas_delete_destination` | **confirm**, **destinationId**, **formId** |
| `pampas_delete_form` | **confirm**, **formId** |
| `pampas_delete_recipient` | **confirm**, **formId**, **recipientId** |
| `pampas_delete_response` | **confirm**, **formId**, reason, **responseId** |
| `pampas_delete_theme_preset` | **confirm**, **presetId** |
| `pampas_download_file` | exportId, fileId, formId, responseId |
| `pampas_duplicate_form` | **formId** |
| `pampas_export_responses` | filter, **formId**, from, query, recipientId, to, verified |
| `pampas_generate_definition` | **formId**, **prompt**, templateId |
| `pampas_generate_form` | documentFile, documentText, documentUrl, key, **name**, **prompt**, templateId, testMode |
| `pampas_get_api_reference` | none |
| `pampas_get_delivery_log` | cursor, destinationId, **formId**, includeBodies, limit |
| `pampas_get_export` | **exportId** |
| `pampas_get_form` | **formId**, include |
| `pampas_get_instance_settings` | none |
| `pampas_get_notification_preferences` | none |
| `pampas_get_publish_preview` | **formId** |
| `pampas_get_respondent_link_template` | **formId** |
| `pampas_get_response` | **formId**, **responseId** |
| `pampas_get_share_settings` | **formId** |
| `pampas_get_summary` | **formId** |
| `pampas_get_template` | **templateId** |
| `pampas_get_update_status` | none |
| `pampas_install_font` | **catalogId** |
| `pampas_list_activity` | filter, limit, offset |
| `pampas_list_api_keys` | limit, offset |
| `pampas_list_destinations` | **formId**, limit, offset |
| `pampas_list_fonts` | includeCatalog, limit, offset |
| `pampas_list_forms` | limit, offset, query, status |
| `pampas_list_notifications` | none |
| `pampas_list_recipients` | **formId**, limit, offset, status |
| `pampas_list_responses` | cursor, filter, **formId**, includeAnswers, limit, recipientId, verified |
| `pampas_list_templates` | limit, offset |
| `pampas_list_theme_presets` | limit, offset |
| `pampas_list_versions` | **formId**, limit, offset |
| `pampas_mark_notifications_read` | notificationIds |
| `pampas_preview_form` | **formId** |
| `pampas_publish_form` | **formId**, retention, revision |
| `pampas_remove_font` | **confirm**, **fontId** |
| `pampas_rename_form` | **formId**, **name** |
| `pampas_reopen_form` | **formId** |
| `pampas_replay_delivery` | **deliveryId**, **formId** |
| `pampas_report_bug` | **description**, **kind**, pageUrl, screenshot, **severity** |
| `pampas_restore_response` | **formId**, **responseId** |
| `pampas_restore_version` | **formId**, **versionId** |
| `pampas_revoke_api_key` | **confirm**, **keyId** |
| `pampas_save_theme_preset` | **name**, **theme** |
| `pampas_search_responses` | **formId**, includeAnswers, **q** |
| `pampas_send_invites` | **formId**, recipientId |
| `pampas_send_reminders` | **formId** |
| `pampas_set_destination` | **destinationId**, enabled, **formId**, mapping |
| `pampas_set_notification_preferences` | choices, inbox |
| `pampas_set_recipient_prefill` | **formId**, **prefill**, **recipientId** |
| `pampas_set_respondent_link_template` | **formId**, **template** |
| `pampas_summarise_responses` | filter, **formId**, recipientId, refresh, verified |
| `pampas_test_destination` | **destinationId**, **formId** |
| `pampas_unpublish_form` | **confirm**, **formId** |
| `pampas_update_destination` | **config**, **destinationId**, **formId** |
| `pampas_update_form_definition` | **definition**, **formId**, **revision** |
| `pampas_update_instance_settings` | operatorContact, orgName |
| `pampas_update_share_settings` | aiEnabled, allowedOrigins, captchaMode, **formId**, removePassword, socialPreview, testMode |
| `pampas_upload_form_asset` | **file**, **formId** |
| `pampas_whoami` | none |
| `pampas_withdraw_version` | **confirm**, **formId**, **versionId** |
