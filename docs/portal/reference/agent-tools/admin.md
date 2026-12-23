---
title: Foxden Admin agent tools
type: reference
generated: products/admin/apps/auth/src/mcp/mcp-contract.json
order: 10
---

# Foxden Admin agent tools

This page is generated from the code. To change it, change the code it is read from.

These are the tools Foxden Admin offers to AI agents. An agent reaches them through the Foxden gateway, under the names below. Parameters in bold are required. A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).

| Tool | Parameters |
| --- | --- |
| `admin_add_directory_rule` | **app**, **connectionId**, **group**, **role** |
| `admin_check_access` | app, identityId |
| `admin_check_domain` | **domain** |
| `admin_clear_my_notifications` | confirm, ids |
| `admin_create_agent` | **email**, **name**, **ownerIdentityId** |
| `admin_create_event_subscription` | **name**, secret, types, **url** |
| `admin_delete_agent_oauth_client` | **clientId**, confirm, **identityId** |
| `admin_delete_directory_rule` | confirm, **ruleId** |
| `admin_delete_event_subscription` | confirm, **subscriptionId** |
| `admin_disconnect_directory` | confirm, **connectionId** |
| `admin_get_ai_limits_and_models` | app |
| `admin_get_ai_usage` | days |
| `admin_get_backups` | none |
| `admin_get_company` | includeLogo |
| `admin_get_home` | none |
| `admin_get_my_notification_preferences` | none |
| `admin_get_my_profile` | none |
| `admin_get_person` | **identityId** |
| `admin_get_product_server_settings` | **app** |
| `admin_get_server_connections` | none |
| `admin_get_server_job` | **job** |
| `admin_get_sign_in_settings` | none |
| `admin_get_system_health` | none |
| `admin_grant_app` | **app**, **identityId**, **role** |
| `admin_invite_person` | apps, email, emails, like, name, orgId, send |
| `admin_list_access_requests` | none |
| `admin_list_ai_vendor_keys` | none |
| `admin_list_assistant_calls` | after, app, before, category, identityRef, period, person, status, tool |
| `admin_list_assistant_controls` | none |
| `admin_list_directory` | none |
| `admin_list_event_subscriptions` | none |
| `admin_list_installable_products` | none |
| `admin_list_invitations` | orgId |
| `admin_list_mcp_keys` | none |
| `admin_list_my_notifications` | none |
| `admin_list_organizations` | none |
| `admin_list_people` | email, limit, orgId, query |
| `admin_list_products` | none |
| `admin_list_scheduled_calls` | none |
| `admin_mark_my_notifications_read` | ids |
| `admin_name_workspace` | **company**, ownName |
| `admin_owners_take_products` | none |
| `admin_read_activity_log` | after, app, before, person |
| `admin_read_product_roles` | **identityId** |
| `admin_remove_ai_vendor_key` | confirm, **provider** |
| `admin_report_bug` | app, **description**, **kind**, pageUrl, screenshots, **severity** |
| `admin_resend_product_invitation` | **app**, **identityId** |
| `admin_reset_ai_routing` | **app**, **tier** |
| `admin_restart_product` | **app** |
| `admin_revoke_app` | **app**, confirm, **identityId**, reason |
| `admin_revoke_invitation` | confirm, **invitationId** |
| `admin_revoke_mcp_key` | confirm, **keyId** |
| `admin_run_server_operation` | confirm, fields, **op** |
| `admin_save_company_brand` | accent, logoBase64, paper, postalAddress, removeLogo, supportEmail |
| `admin_save_person_access` | confirm, **identityId**, identityIds, **levels** |
| `admin_set_ai_deployment_limits` | personDailyCallLimit, personMonthlySpendLimitUsd, totalMonthlySpendLimitUsd |
| `admin_set_ai_limits` | **app**, dailyCallLimit, **enabled**, imagesEnabled, monthlySpendLimitUsd |
| `admin_set_ai_routing` | **app**, maxOutputTokens, **model**, routeAnyway, **tier** |
| `admin_set_assistant_hold` | **app**, callsPerDay, **held**, **kind**, reason, **target** |
| `admin_set_event_subscription_enabled` | **enabled**, **subscriptionId** |
| `admin_set_model_evaluated` | **app**, **evaluated**, **model**, **tier** |
| `admin_set_my_name` | followSignIn, name |
| `admin_set_my_notification_preferences` | **inbox** |
| `admin_set_my_photo` | photoBase64, remove |
| `admin_set_person_status` | confirm, **identityId**, **status** |
| `admin_set_run_without_asking` | **on**, orgId |
| `admin_set_scheduled_call_status` | **action**, confirm, **scheduleId** |
| `admin_set_sign_in_settings` | domain, entra, google, joinByDomain |
| `admin_suite_setup` | none |
| `admin_sync_directory` | **connectionId**, plan |
| `admin_update_product` | **app** |
