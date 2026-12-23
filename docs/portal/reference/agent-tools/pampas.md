---
title: Pampas agent tools
type: reference
generated: products/pampas/lib/mcp/mcp-contract.json
order: 10
---

# Pampas agent tools

This page is generated from the code. To change it, change the code it is read from.

These are the tools Pampas offers to AI agents. An agent reaches them through the Foxden gateway, under the names below. Parameters in bold are required. A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).

| Tool | Parameters |
| --- | --- |
| `pampas_accept_response` | **formId**, **responseId** |
| `pampas_add_recipients` | **authMode**, expiresAt, **formId**, **recipients**, singleUse |
| `pampas_attach_brief_to_fennec` | **formId**, **responseId** |
| `pampas_brief_response` | **formId**, refresh, **responseId** |
| `pampas_create_destination` | **config**, **formId** |
| `pampas_delete_destination` | **confirm**, **destinationId**, **formId** |
| `pampas_delete_recipient` | **confirm**, **formId**, **recipientId** |
| `pampas_delete_response` | **confirm**, **formId**, reason, **responseId** |
| `pampas_download_file` | exportId, fileId, formId, responseId |
| `pampas_export_responses` | filter, **formId**, from, query, recipientId, to, verified |
| `pampas_find_responses` | limit, **query** |
| `pampas_get_delivery_log` | cursor, destinationId, **formId**, includeBodies, limit |
| `pampas_get_publish_preview` | **formId** |
| `pampas_get_response` | **formId**, **responseId** |
| `pampas_get_share_settings` | **formId** |
| `pampas_get_summary` | **formId** |
| `pampas_install_font` | **catalogId** |
| `pampas_list_destinations` | **formId**, limit, offset |
| `pampas_list_fonts` | includeCatalog, limit, offset |
| `pampas_list_forms` | limit, offset, query, status |
| `pampas_list_recipients` | **formId**, limit, offset, status |
| `pampas_list_responses` | cursor, filter, **formId**, includeAnswers, limit, query, recipientId, verified |
| `pampas_list_versions` | **formId**, limit, offset |
| `pampas_preview_form` | **formId** |
| `pampas_publish_form` | **formId**, retention, revision |
| `pampas_reopen_form` | **formId** |
| `pampas_replay_delivery` | **deliveryId**, **formId** |
| `pampas_restore_response` | **formId**, **responseId** |
| `pampas_restore_version` | **formId**, **versionId** |
| `pampas_send_invites` | **formId**, recipientId |
| `pampas_send_reminders` | **formId** |
| `pampas_summarise_responses` | filter, **formId**, recipientId, refresh, verified |
| `pampas_test_destination` | **destinationId**, **formId** |
| `pampas_unpublish_form` | **confirm**, **formId** |
| `pampas_update_destination` | config, **destinationId**, enabled, **formId** |
| `pampas_update_share_settings` | aiEnabled, allowedOrigins, captchaMode, **formId**, removePassword, testMode |
| `pampas_upload_form_asset` | **file**, **formId** |
