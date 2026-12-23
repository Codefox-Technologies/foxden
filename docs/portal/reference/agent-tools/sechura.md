---
title: Sechura agent tools
type: reference
generated: products/sechura/lib/mcp/mcp-contract.json
order: 10
---

# Sechura agent tools

This page is generated from the code. To change it, change the code it is read from.

These are the tools Sechura offers to AI agents. An agent reaches them through the Foxden gateway, under the names below. Parameters in bold are required. A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).

| Tool | Parameters |
| --- | --- |
| `sechura_apply_proposal` | **proposalId**, **version** |
| `sechura_archive_record` | **record** |
| `sechura_cancel_reminder` | **id** |
| `sechura_comment_on_record` | **body**, **record**, visibility |
| `sechura_create_record` | **board**, parent, **title**, values |
| `sechura_decide_approval` | **approval**, comment, **decision**, **generation** |
| `sechura_describe_workspace` | none |
| `sechura_find_records` | board, cursor, include_archived, limit, object_type, search, sort, where |
| `sechura_get_ai_status` | none |
| `sechura_get_automation_run` | **run** |
| `sechura_get_preferences` | none |
| `sechura_get_proposal` | **proposalId** |
| `sechura_get_record` | **record** |
| `sechura_link_records` | **field**, **record**, **target** |
| `sechura_list_access_rules` | none |
| `sechura_list_approvals` | approval, limit |
| `sechura_list_audit_events` | actor, channel, cursor, limit, since, source, until |
| `sechura_list_automation_runs` | automation, limit, record |
| `sechura_list_client_accounts` | include_archived |
| `sechura_list_dashboards` | none |
| `sechura_list_held_emails` | **record** |
| `sechura_list_my_security_events` | cursor, limit |
| `sechura_list_proposals` | limit, status |
| `sechura_list_reminders` | recordId |
| `sechura_list_revisions` | limit |
| `sechura_list_teams` | cursor, limit, search, status |
| `sechura_list_templates` | category |
| `sechura_list_views` | **board** |
| `sechura_move_record_board` | **board**, expected_version, **record** |
| `sechura_move_record_stage` | expected_version, **record**, **stage**, status_field |
| `sechura_my_assignments` | due_by, include_done, limit |
| `sechura_place_record` | after, before, position, **record** |
| `sechura_propose_changes` | **changeSet** |
| `sechura_propose_rollback` | **toRevision** |
| `sechura_query_records` | board, cursor, group_by, include_archived, limit, object_type, search, sort, where |
| `sechura_search` | board, limit, **q** |
| `sechura_set_preference` | **key**, **value** |
| `sechura_set_reminder` | **at**, id, note, **recordId** |
| `sechura_unlink_records` | **field**, **record**, **target** |
| `sechura_update_record` | clear, expected_version, **record**, title, values |
