-- The client record's document kinds and decision topics become two of the
-- ordered option lists (option_list_items, migration 0136), as the call
-- outcomes and reasons did, and an option gains a role, as a stage did
-- (migration 0137). Migration 0141 had put the two lists into
-- picklist_options with a cumulative column of their own; production applied
-- 0141 on 21 Oct 2026, so it stays exactly as it was and this follows it.
--
-- option_list_items takes the two lists and `role`: what an option does that
-- a rule reads. A decision topic's one role is `cumulative`: its decisions
-- stand together rather than the latest replacing the rest (several "never
-- say" lines are all in force at once). The CHECK holds which list takes
-- which role, and modules/settings/option-roles.ts the same pairs.
--
-- The rows are what a fresh instance offers, in the order and words of
-- modules/client-record/vocabulary.ts, which tests/integration/
-- client-record.test.ts holds to them. Generic on purpose: a findings summary
-- or an audit is a report, an offer an internal note. The profile is the
-- company profile's kind, renamed and moved but never archived. A deal has
-- one price at a time, but several scope items, terms, things to say or never
-- say, and technical choices in force at once; and other, where an
-- unclassified decision lands, must never replace the last.
--
-- Nothing is carried over. On 22 Oct 2026 production held no picklist_options
-- rows at all, no document_kinds, decision_topics or
-- confidential_documents_visible_to setting, and no document or decision, so
-- nobody had edited the two lists 0141 made. An instance elsewhere that did
-- keeps those rows and settings where they were (nothing here deletes them),
-- to re-enter on the new lists by hand.
--
-- picklist_options is left alone. Its cumulative column and the two values
-- 0141 added to picklist_options_list_check are unused from this image on,
-- but the image before it selects cumulative through its schema, and it is
-- still serving while the migrate one-shot runs this (and serves again if a
-- failed deploy rolls the image back and keeps the database), so dropping them
-- here would break it. A later migration drops both, in a later release, once
-- no deployed image reads them.
--
-- Rolling the image back and keeping the database: everything here is
-- additive. The older image reads option_list_items one list at a time, by its
-- own three, and never names role, so every row it writes has a NULL role,
-- which the CHECK allows. It reads the kinds and topics from its settings and
-- picklist_options, which this leaves as they were; what an admin changes
-- there while it serves is not seen by this image.
--
-- One CHECK swapped, one added and a nullable column, on a table of a few
-- dozen rows. To undo on a test database, in this order (the two lists' rows
-- first, or the old CHECK refuses to come back, and the migration row last,
-- so the runner applies this file again):
--   DELETE FROM option_list_items WHERE list IN ('document_kind', 'decision_topic');
--   ALTER TABLE option_list_items DROP CONSTRAINT option_list_items_role_check,
--     DROP COLUMN role,
--     DROP CONSTRAINT option_list_items_list_check,
--     ADD CONSTRAINT option_list_items_list_check CHECK (list IN ('call_outcome', 'disqualify_reason', 'lost_reason'));
--   DELETE FROM schema_migrations WHERE name = '0142_client_record_option_lists.sql';
-- Production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE option_list_items
  DROP CONSTRAINT option_list_items_list_check,
  ADD CONSTRAINT option_list_items_list_check
    CHECK (list IN ('call_outcome', 'disqualify_reason', 'lost_reason', 'document_kind', 'decision_topic')),
  ADD COLUMN role text,
  -- Which roles each list has; a list with none takes none. Never NULL when
  -- role is set, since list is NOT NULL.
  ADD CONSTRAINT option_list_items_role_check
    CHECK (role IS NULL OR (list = 'decision_topic' AND role = 'cumulative'));

INSERT INTO option_list_items (list, key, label, position, role) VALUES
  ('document_kind', 'profile', 'Profile', 1, NULL),
  ('document_kind', 'call_summary', 'Call summary', 2, NULL),
  ('document_kind', 'internal_note', 'Internal note', 3, NULL),
  ('document_kind', 'report', 'Report', 4, NULL),
  ('document_kind', 'script', 'Script', 5, NULL),
  ('document_kind', 'deck', 'Deck', 6, NULL),
  ('document_kind', 'proposal', 'Proposal', 7, NULL),
  ('document_kind', 'scope', 'Scope', 8, NULL),
  ('document_kind', 'agreement', 'Agreement', 9, NULL),
  ('document_kind', 'brief', 'Brief', 10, NULL),
  ('document_kind', 'brand_asset', 'Brand asset', 11, NULL),
  ('document_kind', 'web_page', 'Web page', 12, NULL),
  ('document_kind', 'other', 'Other', 13, NULL),
  ('decision_topic', 'price', 'Price', 1, NULL),
  ('decision_topic', 'payment_terms', 'Payment terms', 2, NULL),
  ('decision_topic', 'duration', 'Duration', 3, NULL),
  ('decision_topic', 'team', 'Team', 4, NULL),
  ('decision_topic', 'scope', 'Scope', 5, 'cumulative'),
  ('decision_topic', 'terms', 'Terms', 6, 'cumulative'),
  ('decision_topic', 'messaging', 'Messaging', 7, 'cumulative'),
  ('decision_topic', 'technical', 'Technical', 8, 'cumulative'),
  ('decision_topic', 'other', 'Other', 9, 'cumulative');
