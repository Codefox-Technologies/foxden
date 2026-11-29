---
title: Vulpes agent tools
type: reference
generated: products/library/lib/mcp/mcp-contract.json
order: 10
---

# Vulpes agent tools

This page is generated from the code. To change it, change the code it is read from.

Vulpes offers 177 tools to AI agents. An agent reaches them through the Foxden gateway, under the names below. Parameters in bold are required. A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).

| Tool | Parameters |
| --- | --- |
| `library_add_agent` | **idempotency_key**, **name** |
| `library_add_page_image` | **content_base64**, **idempotency_key**, **page_id** |
| `library_add_person` | **email**, **idempotency_key**, **level**, **name** |
| `library_add_room_items` | **idempotency_key**, opens, **pages**, **room**, section, step_id |
| `library_add_room_reference` | **app**, **document_id**, gated, **idempotency_key**, **room**, summary, title |
| `library_add_starter_templates` | **idempotency_key** |
| `library_add_whole_to_room` | folder, **idempotency_key**, **room**, space |
| `library_allow_artifact_scripts` | **idempotency_key**, **page_id**, **version** |
| `library_answer_access_request` | **answer**, **idempotency_key**, **space**, **user_id** |
| `library_answer_room_question` | answered, **idempotency_key**, **question_id**, reply, **room** |
| `library_apply_configuration` | **configuration**, dry_run, **idempotency_key** |
| `library_apply_update` | **confirm**, **idempotency_key**, **tag** |
| `library_archive_space` | **idempotency_key**, **space** |
| `library_brain_report` | hours, since |
| `library_brain_runs` | capability, limit, run_id, space |
| `library_changes` | channel, cursor, limit, person, session, space, under |
| `library_classify_page` | audience, confidential, **idempotency_key**, **page_id** |
| `library_clear_notifications` | all, **idempotency_key**, ids |
| `library_client_briefing` | **idempotency_key**, **space**, write |
| `library_comment` | **body**, change, **idempotency_key**, **page_id**, pdf_page, proposal_id, quote, quote_after, quote_before, reply_to, resolve, session_id, version |
| `library_create_room` | fennec_deal_id, **idempotency_key**, kind, **name**, pages, prepared_for, space |
| `library_create_space` | fennec_company_id, **idempotency_key**, kind, linked_record_id, **name**, session_id, type, visibility |
| `library_decide_room_approval` | **approval_id**, **decision**, **idempotency_key**, **room** |
| `library_decline_proposal` | all, changes, **idempotency_key**, **proposal_id** |
| `library_decline_proposed_page` | **idempotency_key**, **proposal_id** |
| `library_define_space_type` | agents, columns, default_visibility, emoji, for_one_party, go_letters, graph_slot, holds_rooms, icon, **idempotency_key**, instructions_template, key, link, link_mentions, look, outside_sharing, plural, position, rail_cap, singular, stale_after_days, starting_template |
| `library_delete_comment` | **comment_id**, **confirm**, **idempotency_key** |
| `library_delete_room` | **idempotency_key**, **room** |
| `library_delete_room_type` | **idempotency_key**, **kind** |
| `library_delete_space` | confirm_name, **idempotency_key**, **space** |
| `library_delete_space_type` | **confirm**, **idempotency_key**, **key**, move_to |
| `library_describe_brain` | space |
| `library_describe_brand` | include_logo |
| `library_describe_connections` | none |
| `library_describe_library` | none |
| `library_describe_settings` | none |
| `library_describe_updates` | none |
| `library_diff_versions` | **from**, **page_id**, to |
| `library_discard_followup` | **confirm**, **followup_id**, **idempotency_key** |
| `library_draft_followup` | **idempotency_key**, invitee_id, question_id, **room** |
| `library_draft_page` | **brief**, **idempotency_key**, **page_id** |
| `library_duplicate_page` | **idempotency_key**, **page_id**, title |
| `library_edit_comment` | **body**, **comment_id**, **idempotency_key** |
| `library_edit_page` | base_version, **edits**, **idempotency_key**, link_mentions, note, **page_id**, session_id |
| `library_export_archive` | space |
| `library_export_configuration` | none |
| `library_export_vault` | limit, offset, **space** |
| `library_fill_spaces_of_type` | **idempotency_key**, **key** |
| `library_find_pages_for_room` | interactive, query, **room**, space |
| `library_find_room_references` | **app**, query, **room** |
| `library_find_suite_records` | **in**, query |
| `library_grant_brain_report` | **agent_id**, grant, **idempotency_key** |
| `library_graph` | **action**, bucket, from_page_id, include, limit, max_steps, neighbours, offset, page_id, query, since, space, to_page_id, under |
| `library_invite_to_room` | **how**, **idempotency_key**, message, **people**, **room** |
| `library_link_pages` | **base_version**, **idempotency_key**, note, **page_id**, sentence, session_id, **to_page_id**, type |
| `library_link_space_to_record` | **idempotency_key**, **linked_record_id**, **space** |
| `library_lint` | limit, **space**, stale_days |
| `library_list_ai_sessions` | limit |
| `library_list_closed_spaces` | none |
| `library_list_followups` | limit, room, state |
| `library_list_front_layouts` | **room** |
| `library_list_notifications` | none |
| `library_list_page_shares` | **page_id** |
| `library_list_pages` | before, depth, limit, parent_id, properties, **space**, view |
| `library_list_pdfs` | **page_id** |
| `library_list_people` | page_id |
| `library_list_room_people` | **room** |
| `library_list_room_types` | none |
| `library_list_rooms` | deleted |
| `library_list_signing_templates` | template_id |
| `library_list_space_types` | none |
| `library_list_spaces` | linked_record |
| `library_list_trash` | **space** |
| `library_list_waiting` | kind, limit, space |
| `library_load_past_calls` | **idempotency_key**, load_id, since, start, stop |
| `library_make_company_spaces` | **idempotency_key** |
| `library_make_room_front_page` | brief, html, **idempotency_key**, layout_id, **room**, title |
| `library_mark_followup_sent` | **followup_id**, **idempotency_key**, **text** |
| `library_mark_notifications_read` | **idempotency_key**, ids |
| `library_mark_rendition` | **idempotency_key**, **page_id**, **rendition_of**, session_id |
| `library_merge_pages` | **base_version**, heading, **idempotency_key**, **into_base_version**, **into_page_id**, note, **page_id**, session_id |
| `library_move_page` | after_id, **idempotency_key**, **page_id**, parent_id, session_id, space, title, trash, with_history |
| `library_name_version` | **idempotency_key**, **name**, **page_id**, version |
| `library_new_invitee_link` | **idempotency_key**, **invitee_id**, **room**, send |
| `library_new_room_link` | **confirm**, **idempotency_key**, **room** |
| `library_open_shared` | **idempotency_key**, **share_id** |
| `library_order_room` | **idempotency_key**, **order**, **room** |
| `library_order_space_types` | **idempotency_key**, **keys** |
| `library_page_authors` | **page_id** |
| `library_page_history` | limit, offset, **page_id** |
| `library_pin_space` | **idempotency_key**, **pinned**, **spaces** |
| `library_prepare_room` | allowed_domains, **idempotency_key**, items, kind, name, people, prepared_for, room, session_id, space, who_can_open |
| `library_propose_edit` | **base_version**, **idempotency_key**, **markdown**, note, **page_id**, session_id |
| `library_publish_room` | allowed_domains, **idempotency_key**, **room**, send, who_can_open |
| `library_publish_room_terms` | **idempotency_key**, **room**, **step_id** |
| `library_read_ai_session` | **session_id** |
| `library_read_home` | none |
| `library_read_page` | as, include_comments, include_proposals, limit, mode, offset, **page_id**, section, version, version_name |
| `library_read_page_image` | **hash**, **page_id** |
| `library_read_pages` | limit, mode, **page_ids** |
| `library_read_proposed_page` | **proposal_id**, **space** |
| `library_read_room` | **room** |
| `library_read_room_link` | **room** |
| `library_read_room_settings` | include_logo, **room** |
| `library_read_space_settings` | **space** |
| `library_record_sent` | **idempotency_key**, note, **page_id**, send_id, sent_on, version, withdraw |
| `library_refresh_overview` | **idempotency_key**, **space** |
| `library_refresh_room_deal` | **idempotency_key**, **room** |
| `library_related` | depth, limit, **page_id**, suite |
| `library_remove_room_gate_step` | **confirm**, **idempotency_key**, **room**, **step_id** |
| `library_remove_room_item` | **idempotency_key**, **item**, **room** |
| `library_remove_unopened_joiners` | **confirm**, **idempotency_key**, **room** |
| `library_remove_whole_from_room` | **entry**, **idempotency_key**, **room** |
| `library_rename_room` | **idempotency_key**, **name**, **room** |
| `library_render_pdf` | **idempotency_key**, **page_id**, version |
| `library_report_bug` | **description**, **idempotency_key**, **kind**, page_url, screenshots, **severity** |
| `library_request_rooms_may_show` | **idempotency_key**, **room**, **space** |
| `library_request_space_access` | **idempotency_key**, **space** |
| `library_restore_room` | **idempotency_key**, **room** |
| `library_restore_space` | **idempotency_key**, **space** |
| `library_restore_version` | **base_version**, **idempotency_key**, **page_id**, **version** |
| `library_revert_ai_session` | dry_run, **idempotency_key**, **session_id** |
| `library_revoke_room_invitee` | **confirm**, **idempotency_key**, **invitee_id**, **room** |
| `library_revoke_share` | **confirm**, **idempotency_key**, **page_id**, **share_id** |
| `library_room_activity` | kind, limit, offset, room, since |
| `library_save_page` | assets, audience, **base_version**, content_base64, cut, dry_run, file_name, from_template, html, **idempotency_key**, key, kind, link_mentions, made_from, markdown, note, other_cut_page_id, page_id, parent_id, session_id, source_commit, space, title, untrusted_source, upload_size, version_name |
| `library_search` | changed_after, changed_before, kind, limit, mode, properties, **query**, space, tag, template, under |
| `library_send_followup_answer` | **followup_id**, **idempotency_key**, **reply** |
| `library_send_room_document` | **idempotency_key**, **room**, **step_id** |
| `library_send_room_invitations` | **idempotency_key**, **invitee_ids**, **room** |
| `library_send_test_email` | **idempotency_key** |
| `library_sent_versions` | **key**, limit, space |
| `library_set_brain` | capability, **idempotency_key**, identity_id, on, options, run_cap, space |
| `library_set_brand` | accent, **idempotency_key**, logo_base64, name, paper, remove_logo |
| `library_set_company_name` | **idempotency_key**, **name** |
| `library_set_favourite` | **idempotency_key**, **on**, **page_id** |
| `library_set_fennec_manager` | **idempotency_key**, **user_id** |
| `library_set_hybrid_search` | **idempotency_key**, **on** |
| `library_set_my_name` | **idempotency_key**, **name** |
| `library_set_notification_choices` | ai_mentions, digest, digest_hour, email, **idempotency_key**, inbox, time_zone, topic, waiting_summary, watch_on_edit |
| `library_set_notification_defaults` | digest_hour, **idempotency_key**, time_zone, topics, waiting_overdue_days, waiting_summary |
| `library_set_page_key` | **idempotency_key**, **key**, **page_id** |
| `library_set_person` | active, **idempotency_key**, level, **user_id** |
| `library_set_room_access` | allowed_domains, **idempotency_key**, new_people_per_hour, **room**, **who_can_open** |
| `library_set_room_alerts` | **idempotency_key**, **kinds**, **room**, slack_channel |
| `library_set_room_front_page` | **front_page**, **idempotency_key**, item, page, **room** |
| `library_set_room_gate_step` | **idempotency_key**, kind, move, **room**, step_id, values |
| `library_set_room_item` | address, download_address, download_name, downloads, **idempotency_key**, **item**, latest, old_addresses, opens, print, **room**, shown_while_locked, stamp, step_id, summary, title, version |
| `library_set_room_keeps_up` | **idempotency_key**, **on**, **room** |
| `library_set_room_look` | accent, **idempotency_key**, logo_base64, remove_logo, **room**, **source** |
| `library_set_room_message` | **idempotency_key**, **message**, **room** |
| `library_set_room_sections` | **idempotency_key**, **room**, **sections** |
| `library_set_room_settings` | blocked_domains, check_address_every_visit, closes_on, contact_email, **idempotency_key**, keep_visits_days, prepared_for, **room** |
| `library_set_room_type` | check_address_every_visit, closes_after_days, description, downloads, **idempotency_key**, keep_visits_days, kind, name, offered, print, stamp_pdfs, usual |
| `library_set_space_collaboration` | comments_from, **idempotency_key**, offer_organisation_templates, review_asks, **space**, suggestions_from |
| `library_set_space_look` | emoji, hue, icon, **idempotency_key**, logo_base64, remove_logo, **space** |
| `library_set_space_member` | email, **idempotency_key**, mirror_readers_chosen, **right**, **space**, user_id |
| `library_set_space_mirror` | branch, **idempotency_key**, paths, readers_chosen, remove_credential, repository, rotate_webhook_secret, **space** |
| `library_set_space_quota` | **idempotency_key**, **quota_mb**, **space** |
| `library_set_space_settings` | graph_colour, **idempotency_key**, mirror_readers_chosen, name, rooms_may_show, slug, **space**, visibility |
| `library_set_space_sharing` | **allow_outside_sharing**, **idempotency_key**, **space** |
| `library_set_space_type` | **idempotency_key**, **space**, **type** |
| `library_set_suite_links` | **app**, **idempotency_key**, **on** |
| `library_set_template_scope` | **idempotency_key**, **page_id**, **scope** |
| `library_set_whole_opens` | **entry**, **idempotency_key**, opens, **room**, step_id |
| `library_share_page` | check_address, email, expires_in_days, **idempotency_key**, kind, **page_id**, version |
| `library_share_space` | **idempotency_key**, keeps_up, name, **space** |
| `library_shared_with_me` | none |
| `library_space_holdings` | **space** |
| `library_start_ai_session` | **idempotency_key** |
| `library_suggest_renditions` | limit, **space** |
| `library_tend_space` | **idempotency_key**, **space** |
| `library_unlink_pages` | **base_version**, **idempotency_key**, note, **page_id**, session_id, **to_page_id**, type |
| `library_unpublish_room` | **idempotency_key**, **room** |
| `library_use_front_draft` | **idempotency_key**, **room**, **use** |
| `library_watch` | branch, **idempotency_key**, page_id, space, **watching** |
| `library_withdraw_proposal` | **idempotency_key**, **proposal_id** |
