---
title: Swift agent tools
type: reference
generated: products/growth/lib/mcp/mcp-contract.json
order: 10
---

# Swift agent tools

This page is generated from the code. To change it, change the code it is read from.

These are the tools Swift offers to AI agents. An agent reaches them through the Foxden gateway, under the names below. Parameters in bold are required. A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).

| Tool | Parameters |
| --- | --- |
| `growth_add_by_hand_account` | **handle**, **network**, network_name, profile_url, whose |
| `growth_add_campaign_name` | **label**, slug |
| `growth_add_contact_to_fennec` | **contact_id**, note |
| `growth_add_cost` | **amount_minor**, campaign, **channel_id**, **currency**, **from_day**, note, object_id, object_kind, **to_day** |
| `growth_add_goal` | currency, event_name, form_id, **kind**, **name**, path, prop_key, prop_value, site_id, value, value_kind |
| `growth_add_inbox_note` | **body**, **item_id** |
| `growth_add_listening_feed` | format, **url** |
| `growth_add_outreach_domain` | dkim_selector, **domain** |
| `growth_add_page_domain` | **host**, serves |
| `growth_add_post_note` | mention_ids, **post_id**, **text** |
| `growth_add_post_to_queue` | **confirm**, note, **post_id**, version |
| `growth_add_prospect_reason` | company_domain, contact_id, **kind**, seen_at, source_ref, source_url, **words** |
| `growth_add_report` | chart, columns, compare, **dataset**, description, everyone, filters, from, group_by, limit, measures, **name**, period, sort, to, viewers_may_filter |
| `growth_add_results_note` | **day**, site_id, **text** |
| `growth_add_review_site` | agreement, button_label, **kind**, name, prompt, url |
| `growth_add_score_points` | **contact_id**, group_id, **points**, **reason** |
| `growth_add_sending_domain` | dkim_selector, **domain** |
| `growth_add_service_accounts` | **service_account_ids**, whose |
| `growth_add_testimonial` | author_detail, **author_name**, contact_id, name_as, **text** |
| `growth_add_to_plan` | **object_id**, **object_kind**, **plan_id** |
| `growth_add_to_sequence` | note, **people**, **sequence_id** |
| `growth_add_tracked_site` | cookie_domain, **hosts**, mode, **name**, note |
| `growth_apply_outreach_preset` | **region** |
| `growth_archive_blog_category` | **category_id**, note |
| `growth_archive_blog_post` | **post_id** |
| `growth_archive_campaign_name` | **campaign_name_id** |
| `growth_archive_contacts` | **contact_ids**, restore |
| `growth_archive_form` | **form_id** |
| `growth_archive_goal` | **goal_id** |
| `growth_archive_guide` | **guide_id** |
| `growth_archive_journey` | **confirm**, **journey_id** |
| `growth_archive_page` | **page_id** |
| `growth_archive_plan` | **plan_id**, version |
| `growth_archive_report` | **report_id** |
| `growth_archive_results_report` | **report_id** |
| `growth_archive_segment` | **segment_id** |
| `growth_archive_sender` | **sender_id** |
| `growth_archive_sequence` | **confirm**, **sequence_id** |
| `growth_archive_site` | **site_id** |
| `growth_archive_template` | **template_id** |
| `growth_archive_topic` | **topic_id** |
| `growth_archive_tracked_site` | **site_id** |
| `growth_assign_inbox_item` | **item_id**, **to** |
| `growth_assign_outreach_reply` | **reply_id**, user_id |
| `growth_cancel_campaign` | **campaign_id**, **confirm** |
| `growth_change_contacts_matching` | added_from, added_to, ads, archived, basis, **change**, change_topic_id, do_not_mail, form_id, note, origin, query, segment_id, source, tag, tags, topic_id, topic_state, topic_state_since |
| `growth_change_outreach_rule` | note, **region**, **rule** |
| `growth_check_ad_account` | **account_id** |
| `growth_check_bounce_mailbox` | none |
| `growth_check_campaign` | **campaign_id** |
| `growth_check_email_spam` | campaign_id, journey_id, step_id, template_id |
| `growth_check_journey` | **journey_id** |
| `growth_check_mail_service` | **service_id** |
| `growth_check_outreach_domain` | dkim_selector, **domain_id** |
| `growth_check_page_domain` | **domain_id** |
| `growth_check_post` | **post_id** |
| `growth_check_prospect_address` | **contact_id** |
| `growth_check_reply` | **reply_id** |
| `growth_check_score_rules` | rescore_days |
| `growth_check_sending_domain` | dkim_selector, **domain_id**, service_id |
| `growth_check_sequence` | **sequence_id** |
| `growth_check_social_account` | **account_id** |
| `growth_check_social_network_app` | **app** |
| `growth_check_testimonial_release` | **testimonial_id** |
| `growth_check_uk_company` | name, number |
| `growth_complete_outreach_task` | **step_id** |
| `growth_connect_pampas_form` | confirm, name, topic_ids |
| `growth_connect_pampas_survey` | **name** |
| `growth_create_ad_audience` | account_ids, kind, name, **segment_id**, send_names |
| `growth_create_ad_conversion` | currency, destinations, fixed_value, forms, **name**, **source**, value |
| `growth_create_blog_category` | description, in_menu, **name**, slug |
| `growth_create_campaign` | blog_post_id, campaign_id, name, starter, template_id |
| `growth_create_contact` | attributes, basis, company, **email**, first_name, last_name, note, tags, topic_id |
| `growth_create_feedback_campaign` | name, **review_site_ids** |
| `growth_create_guide` | after_message, button_label, cover, delivery, description, email_line, fields, form_id, **name**, newsletter_ask, note, **title** |
| `growth_create_journey` | name, sender_id, starter, time_zone, topic_id |
| `growth_create_page_test` | auto_promote, name, **page_id** |
| `growth_create_page_translation` | from, **language**, **page_id**, slug |
| `growth_create_plan` | brief, budget_minor, currency, ends_on, goal_kind, goal_target, **name**, owner_id, slug, starts_on |
| `growth_create_post` | **account_ids**, by_hand, document_id, first_comment, first_comment_versions, images, leave_out_signature, link, name, network_options, publish_at, series, series_day, **text**, thread, title, versions, video_id, whose |
| `growth_create_post_share_link` | **confirm**, days, note, **post_id** |
| `growth_create_post_translation` | from, **language**, **post_id**, slug |
| `growth_create_results_report` | addresses, destination_ids, fold_small, frequency, hour, members, **name**, note, report_ids, **sections**, sender_id, share_id, site_id, weekday |
| `growth_create_results_share` | embed, ends, fold_small, **name**, note, password, periods, report_ids, **sections**, site_id |
| `growth_create_segment` | description, **name**, **rules** |
| `growth_create_sender` | **email**, make_default, **name**, reply_to |
| `growth_create_sequence` | name, starter, time_zone |
| `growth_create_short_link` | after_end_destination, after_end_page_id, code, destination, domain_id, ends_at, **name**, note, page_id, password, tags, utm_campaign, utm_medium, utm_source |
| `growth_create_site` | **name**, needs_privacy_notice, note, **origins**, privacy_url |
| `growth_create_studio_blog_post_draft` | again_of, brief, material_ids, name, request_id, source_id, testimonial_ids |
| `growth_create_studio_draft` | again_of, brief, journey_id, material_ids, name, request_id, start_from, step_id, testimonial_ids |
| `growth_create_studio_page_draft` | again_of, block_id, brief, form_id, material_ids, name, page_id, request_id, shape_like, source_id, testimonial_ids |
| `growth_create_studio_post_draft` | account_ids, again_of, brief, day, material_ids, name, post_id, request_id, series_id, source_id, testimonial_id, time_zone |
| `growth_create_studio_routine` | **brief**, makes, material, **name**, place, start_from, **time_zone**, **when** |
| `growth_create_topic` | description, **name**, rule |
| `growth_create_watch_item` | account_ids, inbox_intents, **kind**, languages, **name**, rule_out, sources, **terms**, to_inbox |
| `growth_crop_image` | **area**, **image_id**, shape |
| `growth_delete_post` | **confirm**, **post_id** |
| `growth_delete_post_note` | **confirm**, **note_id** |
| `growth_delete_reply` | **confirm**, **reply_id** |
| `growth_delete_video` | **confirm**, **video_id** |
| `growth_diff_blog_post_versions` | from, **post_id**, to |
| `growth_diff_page_versions` | from, **page_id**, to |
| `growth_discard_import` | **import_id** |
| `growth_discard_journey_draft` | **confirm**, **journey_id** |
| `growth_discard_score_rules_draft` | **revision** |
| `growth_discard_sequence_draft` | **confirm**, **sequence_id** |
| `growth_discard_studio_draft` | **draft_id** |
| `growth_disconnect_ad_account` | **account_id**, **confirm** |
| `growth_disconnect_social_account` | **account_id**, **confirm** |
| `growth_draft_email` | **notes**, tone |
| `growth_draft_outreach_lines` | **people**, request_id, **sequence_id** |
| `growth_draft_outreach_reply` | **reply_id**, **text** |
| `growth_draft_reply` | account_id, **item_id**, **text** |
| `growth_draft_translation` | **id**, **kind**, **language**, request_id |
| `growth_duplicate_campaign` | **campaign_id**, name |
| `growth_duplicate_journey` | **journey_id**, name |
| `growth_duplicate_post` | **post_id**, whose |
| `growth_duplicate_sequence` | name, **sequence_id** |
| `growth_end_page_test` | **test_id** |
| `growth_erase_contact` | **confirm**, **contact_id** |
| `growth_erase_person_data` | **email**, **fingerprint**, handles, note |
| `growth_export_campaign_results` | **campaign_id** |
| `growth_export_contacts` | added_from, added_to, ads, archived, do_not_mail, form_id, origin, query, segment_id, source, tag, topic_id, topic_state, topic_state_since |
| `growth_export_person_data` | cursor, **ref**, **section** |
| `growth_file_mention` | author_key, **published_at**, text, title, **url** |
| `growth_find_person_data` | **email**, handles |
| `growth_find_records` | limit, **query** |
| `growth_find_social_handles` | **account_id**, **query** |
| `growth_fit_post_to_network` | goal, link, **network**, post_id, request_id, text |
| `growth_forget_author` | **confirm**, **item_id** |
| `growth_freeze_segment` | name, **segment_id** |
| `growth_get_ad_audience` | **audience_id** |
| `growth_get_ad_conversion` | **conversion_id** |
| `growth_get_ad_spend` | account_ids, by, **from**, **to** |
| `growth_get_ads_permission` | **contact_id** |
| `growth_get_ads_settings` | none |
| `growth_get_agent_hold` | none |
| `growth_get_arrival` | domain_id |
| `growth_get_audience_summary` | none |
| `growth_get_blog` | none |
| `growth_get_blog_post` | **post_id** |
| `growth_get_blog_post_results` | days, **post_id** |
| `growth_get_bounce_mailbox` | none |
| `growth_get_brand_voice` | none |
| `growth_get_campaign` | **campaign_id** |
| `growth_get_campaign_results` | **campaign_id** |
| `growth_get_campaign_translations` | **campaign_id** |
| `growth_get_company` | none |
| `growth_get_company_address` | none |
| `growth_get_consent_history` | **contact_id** |
| `growth_get_contact` | **contact_id** |
| `growth_get_contact_change` | **change_id** |
| `growth_get_contact_score` | before, **contact_id**, limit |
| `growth_get_contact_touches` | before, **contact_id**, limit |
| `growth_get_destination` | **destination_id** |
| `growth_get_email_archive` | cursor, topic_id |
| `growth_get_enrolment` | **enrolment_id** |
| `growth_get_fennec_link` | none |
| `growth_get_footer_words` | **language** |
| `growth_get_form_embed` | **form_id** |
| `growth_get_forms_default` | none |
| `growth_get_growth_guide` | **area** |
| `growth_get_guide` | **guide_id** |
| `growth_get_guide_results` | days, **guide_id** |
| `growth_get_image` | **image_id** |
| `growth_get_import` | **import_id** |
| `growth_get_inbox_item` | **item_id** |
| `growth_get_journey` | **journey_id** |
| `growth_get_journey_results` | days, **journey_id**, step_id, version |
| `growth_get_journey_translations` | **journey_id** |
| `growth_get_listening_settings` | none |
| `growth_get_mail_service` | **service_id** |
| `growth_get_outreach_health` | none |
| `growth_get_outreach_mailbox` | **mailbox_id** |
| `growth_get_outreach_reply` | **reply_id**, text |
| `growth_get_outreach_rule` | **region** |
| `growth_get_outreach_settings` | none |
| `growth_get_page` | **page_id** |
| `growth_get_page_results` | days, **page_id** |
| `growth_get_page_test` | page_id, test_id |
| `growth_get_page_test_results` | days, **test_id** |
| `growth_get_plan` | **plan_id** |
| `growth_get_post` | **post_id** |
| `growth_get_post_feeds` | none |
| `growth_get_posting_times` | **account_id**, zone |
| `growth_get_privacy_words` | none |
| `growth_get_prospect` | **contact_id** |
| `growth_get_qr_code` | form_id, format, link_id |
| `growth_get_report` | after, compare, filters, from, period, **report_id**, to |
| `growth_get_results_overview` | campaigns |
| `growth_get_results_report` | **report_id** |
| `growth_get_revenue` | by, model, month, period |
| `growth_get_right_now` | **site_id** |
| `growth_get_scoring` | none |
| `growth_get_segment` | **segment_id** |
| `growth_get_sender` | **sender_id** |
| `growth_get_sending_status` | none |
| `growth_get_sequence` | **sequence_id** |
| `growth_get_sequence_handover` | none |
| `growth_get_sequence_results` | **sequence_id** |
| `growth_get_short_link` | days, **link_id** |
| `growth_get_site` | **site_id** |
| `growth_get_site_menu` | domain_id |
| `growth_get_site_results` | days, **site_id** |
| `growth_get_social_account` | **account_id** |
| `growth_get_start_steps` | include_services |
| `growth_get_studio_draft` | **draft_id** |
| `growth_get_studio_material` | **material_id** |
| `growth_get_studio_settings` | none |
| `growth_get_testimonial` | **testimonial_id** |
| `growth_get_tracked_site` | **site_id** |
| `growth_get_tracking` | none |
| `growth_get_tracking_rules` | none |
| `growth_get_video` | **video_id** |
| `growth_get_watch_item` | **watch_item_id** |
| `growth_get_website_breakdown` | **by**, compare, filters, from, limit, period, site, to |
| `growth_get_website_results` | compare, days, filters, from, period, site, to |
| `growth_hand_to_support` | email, **item_id**, name, note |
| `growth_import_contacts` | **consent_confirmed**, csv, files, mapping, preview, **source_statement**, topic_id |
| `growth_invite_member` | **email**, level |
| `growth_keep_journey_path` | **journey_id**, **path**, revision, **step_id** |
| `growth_label_outreach_reply` | **label**, **reply_id** |
| `growth_leave_alone` | contact_id, reply_id |
| `growth_leave_out_held_contacts` | contact_ids, **journey_id** |
| `growth_list_activity` | about, cursor |
| `growth_list_activity_kinds` | none |
| `growth_list_ad_accounts` | none |
| `growth_list_ad_audiences` | none |
| `growth_list_ad_conversion_events` | account_id, **conversion_id**, cursor, limit, state |
| `growth_list_ad_conversion_targets` | **account_id** |
| `growth_list_ad_conversions` | none |
| `growth_list_ad_platforms` | none |
| `growth_list_blog_categories` | archived |
| `growth_list_blog_post_versions` | **post_id** |
| `growth_list_blog_posts` | category_id, limit, state |
| `growth_list_bounce_reports` | cursor, kind, limit, matched, source |
| `growth_list_calendar` | **from**, kinds, networks, plan_id, states, **to** |
| `growth_list_campaign_links` | **campaign_id** |
| `growth_list_campaign_names` | archived |
| `growth_list_campaign_recipients` | **campaign_id**, cursor, limit, outcome, query, reason, state |
| `growth_list_campaigns` | cursor, limit, state |
| `growth_list_channels` | none |
| `growth_list_contact_activity` | before, **contact_id**, kinds, limit |
| `growth_list_contact_emails` | **contact_id** |
| `growth_list_contacts` | added_from, added_to, ads, archived, cursor, do_not_mail, form_id, limit, origin, query, segment_id, sort, source, tag, topic_id, topic_state, topic_state_since |
| `growth_list_costs` | year |
| `growth_list_datasets` | none |
| `growth_list_destinations` | none |
| `growth_list_dmarc_reports` | **domain_id**, limit |
| `growth_list_email_blocks` | none |
| `growth_list_fennec_stages` | none |
| `growth_list_forgotten_authors` | none |
| `growth_list_form_signups` | cursor, **form_id**, limit, state |
| `growth_list_forms` | archived |
| `growth_list_goals` | compare, filters, from, period, site, to |
| `growth_list_growth_events` | none |
| `growth_list_guide_requests` | cursor, **guide_id**, limit |
| `growth_list_guides` | state |
| `growth_list_ideas` | used |
| `growth_list_images` | cursor, limit, query |
| `growth_list_imports` | cursor, limit |
| `growth_list_inbox` | after, assigned, kinds, limit, moods, sources, status, watch_item_id |
| `growth_list_invitations` | none |
| `growth_list_journey_contacts` | contact_id, cursor, exit_reason, journey_id, limit, state, step_id |
| `growth_list_journey_kinds` | none |
| `growth_list_journeys` | cursor, limit, state, waiting |
| `growth_list_languages` | none |
| `growth_list_listening_sources` | none |
| `growth_list_mail_services` | none |
| `growth_list_members` | none |
| `growth_list_mentions` | after, from, in_inbox, limit, moods, order, sources, to, watch_item_id |
| `growth_list_outreach_domains` | none |
| `growth_list_outreach_mailboxes` | none |
| `growth_list_outreach_presets` | none |
| `growth_list_outreach_replies` | assigned, label, mailbox_id, status |
| `growth_list_outreach_rules` | none |
| `growth_list_outreach_tasks` | user_id |
| `growth_list_page_blocks` | none |
| `growth_list_page_domains` | none |
| `growth_list_page_versions` | **page_id** |
| `growth_list_pages` | limit, state |
| `growth_list_plans` | archived |
| `growth_list_post_series` | time_zone |
| `growth_list_post_share_links` | **post_id** |
| `growth_list_post_translations` | **post_id** |
| `growth_list_posting_services` | none |
| `growth_list_posts` | account_id, after, from, in_queue, limit, state, to, whose |
| `growth_list_prospects` | cursor, has_reason, limit, region, rule, score_at_least, score_band, state |
| `growth_list_reports` | archived |
| `growth_list_results_reports` | none |
| `growth_list_results_shares` | none |
| `growth_list_review_sites` | none |
| `growth_list_scored_contacts` | after, heating_up_days, limit, score_key, threshold_id |
| `growth_list_segment_contacts` | cursor, limit, query, **segment_id**, sort |
| `growth_list_segment_fields` | none |
| `growth_list_segments` | archived |
| `growth_list_senders` | include_archived |
| `growth_list_sending_domains` | none |
| `growth_list_sequence_people` | **sequence_id**, state |
| `growth_list_sequence_starters` | none |
| `growth_list_sequences` | archived |
| `growth_list_service_accounts` | whose |
| `growth_list_short_links` | limit, query, state, tag |
| `growth_list_site_events` | compare, filters, from, period, site, to |
| `growth_list_sites` | state |
| `growth_list_social_accounts` | whose |
| `growth_list_social_networks` | none |
| `growth_list_studio_drafts` | kind, state |
| `growth_list_studio_material` | kinds, query, since |
| `growth_list_studio_routines` | none |
| `growth_list_suppressions` | cursor, limit, query, reason |
| `growth_list_surveys` | none |
| `growth_list_templates` | archived |
| `growth_list_testimonials` | contact_id, cursor, featured, limit, state |
| `growth_list_topics` | include_archived |
| `growth_list_tracked_sites` | archived |
| `growth_list_videos` | after, limit, q |
| `growth_list_waiting` | kind |
| `growth_list_waiting_campaigns` | none |
| `growth_list_watch_items` | state |
| `growth_list_won_deals` | kind, limit, model, month, offset, period |
| `growth_make_image` | **description**, request_id, shape |
| `growth_make_lead_from_item` | company, email, **item_id**, name, note |
| `growth_make_linkedin_conversion_rule` | **account_id**, **name**, **type** |
| `growth_mark_posted_by_hand` | **account_id**, link, **post_id** |
| `growth_mark_prospect` | **contact_id**, **state** |
| `growth_markdown_to_email_blocks` | **markdown** |
| `growth_move_blog_post` | **at**, note, **post_id**, zone |
| `growth_move_calendar_item` | **at**, confirm, fingerprint, **id**, **kind** |
| `growth_move_calendar_items` | dry_run, **items** |
| `growth_move_to_inbox` | **item_id** |
| `growth_note_item_on_contact` | **contact_id**, **item_id**, note |
| `growth_note_outreach_rule_checked` | library_file_id, **note**, **region** |
| `growth_pause_ad_audience` | **audience_id** |
| `growth_pause_ad_conversion` | **conversion_id** |
| `growth_pause_campaign` | **campaign_id** |
| `growth_pause_enrolment` | **enrolment_id** |
| `growth_pause_journey` | **journey_id** |
| `growth_pause_outreach_mailbox` | **mailbox_id**, note |
| `growth_pause_results_report` | **report_id** |
| `growth_pause_sequence` | **sequence_id** |
| `growth_pick_campaign_winner` | **campaign_id**, **confirm**, fingerprint, **subject** |
| `growth_preview_ad_audience` | account_ids, kind, **segment_id** |
| `growth_preview_campaign_audience` | audience, **campaign_id**, cursor, group, limit, segment_id, topic_id |
| `growth_preview_channels` | **channels**, **rules** |
| `growth_preview_enrolment` | **contact_ids**, lines, **sequence_id** |
| `growth_preview_segment` | **rules**, segment_id |
| `growth_promote_page_test_variant` | **confirm**, fingerprint, **letter**, note, **test_id** |
| `growth_propose_brand_voice_from_site` | **address** |
| `growth_publish_blog_post` | at, **confirm**, fingerprint, note, **post_id**, zone |
| `growth_publish_journey` | **confirm**, entrants, fingerprint, **journey_id**, move, note |
| `growth_publish_page` | **confirm**, fingerprint, note, **page_id** |
| `growth_publish_post` | **confirm**, note, **post_id**, version |
| `growth_publish_post_again` | **confirm**, note, **post_id** |
| `growth_publish_score_rules` | note, rescore_days, **revision** |
| `growth_publish_sequence` | **confirm**, **fingerprint**, note, **sequence_id** |
| `growth_publish_site_menu` | **confirm**, **domain_id**, fingerprint, note |
| `growth_read_bounce_mailbox` | none |
| `growth_read_fennec_deals` | none |
| `growth_read_item_again` | **item_id** |
| `growth_read_listening_source_now` | **source** |
| `growth_read_post_results` | **post_id** |
| `growth_record_ads_no` | **contact_id**, note |
| `growth_record_outcome` | **enrolment_id**, **outcome** |
| `growth_remove_ad_audience` | account_id, **audience_id**, **confirm** |
| `growth_remove_bounce_mailbox` | **confirm**, **mailbox_address** |
| `growth_remove_campaign_translation` | **campaign_id**, **language** |
| `growth_remove_contacts_from_journey` | **contact_ids**, **journey_id** |
| `growth_remove_cost` | **confirm**, **cost_id** |
| `growth_remove_destination` | **confirm**, **destination_id** |
| `growth_remove_forgotten_author` | **author_key** |
| `growth_remove_from_plan` | **object_id**, **object_kind**, **plan_id** |
| `growth_remove_from_sequence` | **enrolment_id** |
| `growth_remove_journey_translation` | **journey_id**, **language**, **step_id** |
| `growth_remove_listening_feed` | **feed_id** |
| `growth_remove_listening_provider` | **confirm**, **source** |
| `growth_remove_mail_service` | **confirm**, **service_id** |
| `growth_remove_outreach_domain` | **confirm**, **domain_id** |
| `growth_remove_outreach_mailbox` | **confirm**, **mailbox_id** |
| `growth_remove_page_domain` | **domain_id** |
| `growth_remove_results_note` | **note_id** |
| `growth_remove_review_site` | **confirm**, **review_site_id** |
| `growth_remove_sending_domain` | **confirm**, **domain_id** |
| `growth_remove_social_network_app` | **app**, **confirm** |
| `growth_remove_studio_routine` | **confirm**, **routine_id** |
| `growth_render_blog_post` | document, post_id, version |
| `growth_render_email` | campaign_id, contact_id, document, place, show, subject, template_id |
| `growth_render_page` | as, document, page_id, version |
| `growth_repeat_post` | **confirm**, **every**, **first_at**, note, **post_id**, **times**, version, zone |
| `growth_resolve_reply` | **outcome**, **reply_id**, url |
| `growth_restore_blog_category` | **category_id**, note |
| `growth_restore_blog_post` | **post_id** |
| `growth_restore_blog_post_version` | **post_id**, **version** |
| `growth_restore_guide` | **guide_id** |
| `growth_restore_page` | **page_id** |
| `growth_restore_page_version` | **page_id**, **version** |
| `growth_restore_segment` | **segment_id** |
| `growth_restore_site` | **site_id** |
| `growth_restore_studio_draft` | **draft_id** |
| `growth_restore_topic` | **topic_id** |
| `growth_resume_ad_audience` | **audience_id**, **confirm**, note |
| `growth_resume_ad_conversion` | **confirm**, **conversion_id**, note |
| `growth_resume_campaign` | **campaign_id** |
| `growth_resume_journey` | **confirm**, **journey_id** |
| `growth_resume_outreach_mailbox` | **mailbox_id** |
| `growth_resume_sequence` | **confirm**, **sequence_id** |
| `growth_revoke_invitation` | **confirm**, **invitation_id** |
| `growth_revoke_post_share_link` | **share_link_id** |
| `growth_revoke_results_share` | **share_id** |
| `growth_run_report` | after, columns, compare, **dataset**, filters, from, group_by, limit, measures, period, sort, to |
| `growth_run_studio_routine` | **routine_id** |
| `growth_save_campaign_as_template` | **campaign_id**, name |
| `growth_save_item_as_idea` | clear, **item_id**, note |
| `growth_schedule_campaign` | **at**, **campaign_id**, **confirm**, fingerprint, note, timing, window_hours |
| `growth_schedule_post` | **at**, **confirm**, note, **post_id**, version |
| `growth_send_ad_conversion_again` | **account_id**, **event_id** |
| `growth_send_campaign` | **campaign_id**, **confirm**, fingerprint, note, timing, window_hours |
| `growth_send_journey_email_test` | **journey_id**, language, **step_id** |
| `growth_send_outreach_reply` | **confirm**, note, **reply_id**, **text** |
| `growth_send_past_ad_conversions` | **confirm**, **conversion_id**, note |
| `growth_send_reply` | **confirm**, note, **reply_id**, version |
| `growth_send_results_report_preview` | **report_id** |
| `growth_send_test_campaign` | as_contact_id, **campaign_id**, language, sender_id, show |
| `growth_send_test_email` | **sender_id**, service_id |
| `growth_send_test_template` | as_contact_id, document, sender_id, show, subject, template_id |
| `growth_set_account_signature` | **account_id**, **words** |
| `growth_set_ad_account_uses` | **account_id**, **uses** |
| `growth_set_agent_hold` | **on** |
| `growth_set_brand_voice` | examples, hashtags, sign_off, tone, words_to_avoid, words_to_use |
| `growth_set_campaign_archive` | **campaign_id**, note, **show** |
| `growth_set_campaign_test` | **campaign_id**, pick, remove, sender_id_b, sender_id_c, share_percent, subject, subject_c, versions, wait_minutes, what |
| `growth_set_campaign_translation` | **campaign_id**, document, from, **language**, subject |
| `growth_set_campaign_translation_ready` | **campaign_id**, **language**, **ready** |
| `growth_set_channels` | **channels**, **fingerprint**, **rules** |
| `growth_set_company_address` | address, refuse_to_send_without |
| `growth_set_company_name` | **name** |
| `growth_set_daily_limit` | confirmation_limit, **daily_limit** |
| `growth_set_default_sender` | **sender_id** |
| `growth_set_domain_ramp` | **domain_id**, **slow_start** |
| `growth_set_enrolment_lines` | **enrolment_id**, **lines** |
| `growth_set_footer_words` | **language**, **unsubscribe**, **why** |
| `growth_set_forms_default` | **confirm** |
| `growth_set_frequency_cap` | days, emails, off |
| `growth_set_guide_file` | **content_base64**, **file_name**, **guide_id**, note |
| `growth_set_inbox_item_status` | **item_id**, **status** |
| `growth_set_journey_topics_rule` | **off_only** |
| `growth_set_journey_translation` | document, from, **journey_id**, **language**, **step_id**, subject |
| `growth_set_languages` | add, default, on, remove |
| `growth_set_member_level` | **level**, **user_id** |
| `growth_set_mention_mood` | about, **item_id**, **mood** |
| `growth_set_outreach_mailbox` | ceiling, **mailbox_id**, signature |
| `growth_set_outreach_reply_status` | **reply_id**, **status** |
| `growth_set_outreach_settings` | ai_sort, bounce_pause, ceiling, company_reply, deal_stages, extra_throwaway, gap_max_seconds, gap_min_seconds, one_at_a_time, privacy_url, ramp_start, ramp_step, reply_keep_days, source_words, stop_words, wait_for_support, window |
| `growth_set_own_channel_reading` | **account_id**, **on** |
| `growth_set_post_alerts` | **times** |
| `growth_set_post_feed` | account_ids, feed_id, **kind**, on, per_day, plan, short_only, words_before |
| `growth_set_posting_times` | **account_id**, copy_to, **times**, **zone** |
| `growth_set_prospect_facts` | **contact_id**, published_url, region, sole_trader, subscriber |
| `growth_set_results_rules` | blog_no_countries, blog_views_only, default_model, lookback_days, note, pages_no_countries, pages_views_only, revenue_seen_by |
| `growth_set_sending_limits` | messages_per_second, pause_at_bounce_percent, pause_at_complaint_percent, soft_bounces_in_row |
| `growth_set_site_menu` | domain_id, **items** |
| `growth_set_site_popup` | note, **popup**, **site_id** |
| `growth_set_social_account_place` | **account_id**, place |
| `growth_set_start_tracks` | **tracks** |
| `growth_set_studio_settings` | quotes_need_release, read_calls, read_meetings, read_pages, release_name_field, release_role, release_template_id, release_withdraw_field, release_words_field, say_ai_pictures |
| `growth_set_tracking` | count_opens, keep_months, keep_until_deleted, on |
| `growth_set_tracking_rules` | honour_gpc, join_from_email, keep_click_ids, known_line, known_needs_yes, note, privacy_url, rule_elsewhere, rule_eu, rule_uk, rule_unknown, tag_email_links, visits_keep_months, words |
| `growth_share_blog_post` | **post_id** |
| `growth_shorten_post_link` | **post_id**, url, version |
| `growth_skip_outreach_task` | **step_id** |
| `growth_start_ad_audience` | **audience_id**, **confirm**, fingerprint, note |
| `growth_start_ad_conversion` | **confirm**, **conversion_id**, fingerprint, note |
| `growth_start_journey` | **confirm**, entrants, fingerprint, **journey_id**, note |
| `growth_start_page_test` | **confirm**, fingerprint, note, **test_id** |
| `growth_start_sequence` | **confirm**, **fingerprint**, note, **sequence_id** |
| `growth_start_sequence_handover` | **confirm**, **scope** |
| `growth_stop_contact_visits` | **contact_id** |
| `growth_stop_destination_events` | **destination_id**, **event_types** |
| `growth_stop_enrolment` | **enrolment_id** |
| `growth_stop_person_data` | **email**, handles, received, stops |
| `growth_stop_repeats` | **post_id** |
| `growth_stop_scoring_contact` | **contact_id** |
| `growth_stop_using_mail_service` | **service_id** |
| `growth_subscribe_contacts` | basis, **contact_ids**, note, **topic_id** |
| `growth_suggest_outreach_reply` | **message_id** |
| `growth_suggest_page_words` | **page_id**, request_id |
| `growth_suggest_reply` | **item_id**, request_id |
| `growth_suggest_subject_lines` | campaign_id, draft_id, journey_id, request_id, step_id |
| `growth_suppress_email` | **email**, note |
| `growth_sync_ad_audience_now` | **audience_id** |
| `growth_sync_fennec_now` | none |
| `growth_tag_contacts` | **contact_ids**, **tags** |
| `growth_take_back_reply` | **reply_id** |
| `growth_test_destination` | **destination_id**, event_type |
| `growth_test_watch_terms` | languages, rule_out, **terms** |
| `growth_turn_off_destination` | **destination_id** |
| `growth_turn_off_short_link` | **link_id** |
| `growth_turn_off_site` | **site_id** |
| `growth_turn_off_site_popup` | **site_id** |
| `growth_turn_off_site_survey` | **site_survey_id** |
| `growth_turn_off_survey_link` | **survey_id** |
| `growth_turn_on_destination` | **destination_id** |
| `growth_turn_on_guide` | fingerprint, **guide_id**, note |
| `growth_turn_on_short_link` | **link_id**, note |
| `growth_turn_on_site` | fingerprint, note, **site_id** |
| `growth_turn_on_site_popup` | note, **site_id** |
| `growth_turn_scoring_off` | **confirm**, **version** |
| `growth_undo_page_test_promotion` | **test_id** |
| `growth_unpublish_blog_post` | **post_id** |
| `growth_unpublish_page` | **page_id** |
| `growth_unpublish_site_menu` | domain_id |
| `growth_unschedule_blog_post` | **post_id** |
| `growth_unschedule_post` | **post_id** |
| `growth_unsubscribe_contacts` | **contact_ids**, **topic_id** |
| `growth_unsuppress_email` | **confirm**, **email** |
| `growth_untag_contacts` | **contact_ids**, **tags** |
| `growth_update_ad_audience` | account_ids, **audience_id**, kind, name, segment_id, send_names |
| `growth_update_ad_conversion` | **conversion_id**, currency, destinations, fixed_value, forms, name, source, value |
| `growth_update_ads_settings` | audience_rule, click_ids_yes_only, conversion_rule, leave_out_eea, meta_limited_data_use, question, sync_at, sync_zone, yes_names_only |
| `growth_update_blog` | description, domain_id, end_form_id, end_guide_id, look, name, note |
| `growth_update_blog_category` | **category_id**, description, in_menu, name, note, position, slug |
| `growth_update_contact` | attributes, company, **contact_id**, email, first_name, language, last_name, tags |
| `growth_update_cost` | amount_minor, campaign, channel_id, **cost_id**, count_with_ads, currency, from_day, note, object_id, object_kind, to_day |
| `growth_update_email_archive` | address, form_id, on, search_engines, show_new, **topic_id** |
| `growth_update_goal` | currency, event_name, form_id, **goal_id**, kind, name, path, prop_key, prop_value, site_id, value, value_kind |
| `growth_update_guide` | after_message, button_label, cover, delivery, description, email_line, fields, form_id, **guide_id**, name, newsletter_ask, note, title |
| `growth_update_journey` | definition, description, **journey_id**, name, revision |
| `growth_update_journey_email` | document, **journey_id**, label, preheader, revision, sender_id, **step_id**, subject |
| `growth_update_listening_settings` | ai_daily_per_item, ai_month_limit_usd, ai_on, answer_by, authors_name_only, breach_minutes, export_leave_out_who, fennec_lead_source, intents, keep_days, reply_line_minutes, watch_items_limit, watch_words_limit |
| `growth_update_listening_source` | days, mastodon_servers, on, **source**, subreddits, thread_id, url |
| `growth_update_page_domain` | **domain_id**, **front_door_link_id** |
| `growth_update_page_test` | auto_promote, name, **test_id**, weights |
| `growth_update_page_test_variant` | document, label, **letter**, remove, **test_id**, weight |
| `growth_update_plan` | brief, budget_minor, currency, ends_on, goal_kind, goal_target, name, owner_id, **plan_id**, starts_on, **version** |
| `growth_update_post` | account_ids, by_hand, document_id, first_comment, first_comment_versions, image_ops, images, leave_out_signature, link, name, network_options, **post_id**, publish_at, series, series_day, text, thread, title, version, versions, versions_merge, video_id |
| `growth_update_post_note` | mention_ids, **note_id**, **text** |
| `growth_update_post_series` | **about**, **series_id** |
| `growth_update_reply` | account_id, **reply_id**, text |
| `growth_update_report` | chart, columns, compare, dataset, description, everyone, filters, fingerprint, from, group_by, limit, measures, name, period, **report_id**, sort, to, viewers_may_filter |
| `growth_update_results_report` | addresses, destination_ids, fold_small, frequency, hour, members, name, note, remove_recipient_ids, **report_id**, report_ids, sections, sender_id, share_id, site_id, weekday |
| `growth_update_results_share` | embed, ends, fold_small, name, note, password, periods, remove_password, report_ids, sections, **share_id**, site_id |
| `growth_update_review_site` | agreement, button_label, name, prompt, **review_site_id**, url |
| `growth_update_score_rules` | model, remove, revision, rule |
| `growth_update_segment` | description, name, rules, **segment_id** |
| `growth_update_sender` | email, name, reply_to, **sender_id** |
| `growth_update_sequence` | daily_new, definition, description, name, revision, rule_entries, **sequence_id**, time_zone |
| `growth_update_short_link` | after_end_destination, after_end_page_id, code, destination, domain_id, ends_at, **link_id**, name, no_countries, page_id, password, remove_password, tags, utm_campaign, utm_medium, utm_source |
| `growth_update_site` | form_ids, guide_ids, name, needs_privacy_notice, note, origins, privacy_url, **site_id**, walls |
| `growth_update_studio_routine` | brief, makes, material, name, on, place, **routine_id**, start_from, time_zone, when |
| `growth_update_testimonial` | author_detail, author_name, featured, **testimonial_id**, text |
| `growth_update_topic` | description, name, rule, **topic_id** |
| `growth_update_tracked_site` | clicks_after_yes, collect, cookie_domain, devices_after_yes, hosts, mode, name, needs_privacy_notice, no_countries, note, regions, remember_after_yes, **site_id**, spike_alert, views_only |
| `growth_update_video` | alt, clear_cover, cover_at_ms, cover_image_id, name, **video_id** |
| `growth_update_watch_item` | account_ids, inbox_intents, kind, languages, name, rule_out, sources, state, terms, to_inbox, **watch_item_id** |
| `growth_upload_document` | content_base64, name, url |
| `growth_upload_image` | **content_base64**, file_name |
| `growth_upload_video` | content_base64, name, url |
| `growth_use_studio_draft` | **as**, **draft_id**, name, post_id, revision, slug, subject_index, version |
| `growth_whoami` | none |
| `growth_withdraw_testimonial` | **confirm**, **note**, **testimonial_id** |
