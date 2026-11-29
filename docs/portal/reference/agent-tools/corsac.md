---
title: Corsac agent tools
type: reference
generated: products/corsac/lib/mcp/mcp-contract.json
order: 10
---

# Corsac agent tools

This page is generated from the code. To change it, change the code it is read from.

Corsac offers 76 tools to AI agents. An agent reaches them through the Foxden gateway, under the names below. Parameters in bold are required. A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).

| Tool | Parameters |
| --- | --- |
| `corsac_add_recipient` | access_code, **document_id**, **email**, **name**, order_index, role, role_name |
| `corsac_apply_update` | **confirm**, **tag** |
| `corsac_archive_document` | **document_id** |
| `corsac_bulk_send_template` | **confirm**, **rows**, **template_id** |
| `corsac_clear_notifications` | **confirm**, ids, **scope** |
| `corsac_create_document` | filename, ordering, **pdf_base64**, test_mode, **title** |
| `corsac_create_document_from_template` | prefill, **roles**, **template_id**, test_mode, title |
| `corsac_create_document_link` | **document_id**, expires_at |
| `corsac_create_template` | filename, ordering, **pdf_base64**, test_mode, **title** |
| `corsac_create_template_direct_link` | **template_id** |
| `corsac_create_webhook` | **events**, **url** |
| `corsac_delete_document` | **confirm**, **document_id** |
| `corsac_delete_template` | **confirm**, **template_id** |
| `corsac_delete_webhook` | **confirm**, **webhook_id** |
| `corsac_detect_fields` | **document_id** |
| `corsac_download_document` | **document_id**, file |
| `corsac_forget_contact` | **confirm**, **contact_id** |
| `corsac_get_audit_log` | **document_id**, include_canonical, limit, offset |
| `corsac_get_bulk_batch` | **batch_id** |
| `corsac_get_company_settings` | none |
| `corsac_get_document` | **document_id** |
| `corsac_get_document_links` | **document_id** |
| `corsac_get_me` | none |
| `corsac_get_notification_preferences` | none |
| `corsac_get_settings` | none |
| `corsac_get_sharing_settings` | none |
| `corsac_get_template` | **template_id** |
| `corsac_get_update_status` | none |
| `corsac_get_webhook` | cursor, limit, **webhook_id** |
| `corsac_invite_user` | **email**, role |
| `corsac_list_api_keys` | limit, offset |
| `corsac_list_archived` | limit, offset |
| `corsac_list_contacts` | limit |
| `corsac_list_invites` | limit, offset |
| `corsac_list_jobs` | limit, status |
| `corsac_list_notifications` | limit |
| `corsac_list_templates` | limit, offset |
| `corsac_list_users` | limit, offset |
| `corsac_list_webhooks` | limit, offset |
| `corsac_mark_notifications_read` | ids |
| `corsac_pending_actions` | include_test, limit, offset |
| `corsac_place_field` | **document_id**, **h**, label, options, **page**, read_only, **recipient_id**, required, **type**, value, **w**, **x**, **y** |
| `corsac_preview_bulk_send` | csv, csv_base64, **template_id** |
| `corsac_redetect_fields` | **confirm**, **document_id** |
| `corsac_remind_recipient` | **document_id**, **recipient_id** |
| `corsac_remove_field` | **confirm**, **field_id** |
| `corsac_remove_recipient` | **confirm**, **recipient_id** |
| `corsac_report_bug` | **description**, **kind**, page_url, screenshot_base64, **severity** |
| `corsac_restore_document` | **document_id** |
| `corsac_retry_job` | **job_id** |
| `corsac_revoke_api_key` | **confirm**, **key_id** |
| `corsac_revoke_document_link` | **confirm**, **document_id** |
| `corsac_revoke_invite` | **confirm**, **invite_id** |
| `corsac_revoke_template_direct_link` | **confirm**, **template_id** |
| `corsac_save_as_template` | **document_id**, title |
| `corsac_search_documents` | bulk_batch_id, cursor, include_test, limit, owner_id, query, status, visibility |
| `corsac_send_document` | **confirm**, **document_id** |
| `corsac_set_document_visibility` | **document_id**, **visibility** |
| `corsac_set_library_filing` | from, **kinds** |
| `corsac_set_library_room_delivery` | **delivery** |
| `corsac_set_template_role` | email, name, new_role, recipient_id, role, **template_id** |
| `corsac_set_user_active` | **active**, **confirm**, **user_id** |
| `corsac_set_user_role` | **role**, **user_id** |
| `corsac_set_webhook_enabled` | **confirm**, **enabled**, **webhook_id** |
| `corsac_share_document` | **document_id**, **email** |
| `corsac_suggest_invite` | **document_id** |
| `corsac_unshare_document` | **document_id**, **email** |
| `corsac_update_branding` | accent, footer, logo_base64, name, remove_logo, support_email |
| `corsac_update_field` | **field_id**, h, label, options, page, read_only, recipient_id, required, type, value, w, x, y |
| `corsac_update_notification_preferences` | choices, inbox |
| `corsac_update_recipient` | access_code, email, name, **recipient_id** |
| `corsac_update_send_settings` | **document_id**, email_message, email_subject, expires_at, ordering, otp_required, reminder_cadence_days, reminder_cap, signer_order, signers_may_delegate |
| `corsac_update_settings` | default_sharing, embed_origins, reminder_cadence_days, reminder_cap, retention_years, tsa_urls |
| `corsac_update_template` | **template_id**, test_mode, title |
| `corsac_verify_pdf` | **pdf_base64** |
| `corsac_void_document` | **confirm**, **document_id**, reason |
