-- Each call outcome says where it is offered and which words mean it (PROC-07
-- and N4, the configuration plan's Day 8), set in "Edit list..." beside the
-- outcome picker in a lead's Log activity, and over MCP with
-- set_picklist_option:
--
-- - offered_at: before_meeting (a lead before its discovery meeting, or
--   parked), discovery (at the meeting-held stage and after), or NULL for
--   always. It was two fixed groups in code (EARLY_OUTCOMES and
--   DISCOVERY_OUTCOMES), keyed to the shipped stages, so an outcome an admin
--   added was offered everywhere and a stage an admin added got every outcome.
-- - dialer_words: a dialer disposition holding one of them maps to the outcome
--   (DISPOSITION_WORDS in code). The disposition names are each team's own,
--   set up in its dialer.
-- - voicemail_words: a transcript holding one of them was a voicemail, the
--   outcome's (VOICEMAIL_MARKERS in code); only an outcome whose role is
--   no_contact holds them.
--
-- The ten shipped outcomes get what the code held, on every database: they are
-- the product's defaults, and an instance's own outcomes keep NULL and no
-- words, which is what they had. Nothing a call already stored changes.
--
-- To undo on a test database: ALTER TABLE option_list_items DROP CONSTRAINT
-- option_list_items_call_outcome_only, DROP COLUMN offered_at, DROP COLUMN
-- dialer_words, DROP COLUMN voicemail_words. Production rolls back the image.
SET LOCAL lock_timeout = '5s';

ALTER TABLE option_list_items
  ADD COLUMN offered_at text CHECK (offered_at IN ('before_meeting', 'discovery')),
  ADD COLUMN dialer_words text[] NOT NULL DEFAULT '{}',
  ADD COLUMN voicemail_words text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT option_list_items_call_outcome_only
    CHECK (list = 'call_outcome' OR (offered_at IS NULL AND dialer_words = '{}' AND voicemail_words = '{}'));

UPDATE option_list_items i SET offered_at = v.offered_at, dialer_words = v.words
FROM (VALUES
  ('call_connected', 'before_meeting', ARRAY['connected', 'answered', 'reached']),
  ('busy', 'before_meeting', ARRAY['busy']),
  ('no_answer', 'before_meeting', ARRAY['voicemail', 'voice mail', 'mailbox', 'answering machine', 'no answer', 'no-answer', 'unanswered', 'not answered', 'missed']),
  ('meeting_booked', 'before_meeting', ARRAY['meeting', 'booked', 'demo booked']),
  ('do_not_contact', 'before_meeting', ARRAY['do not', 'do-not', 'dnc']),
  ('wrong_number', 'before_meeting', ARRAY['wrong number', 'wrong_number', 'wrong num']),
  ('qualified_opportunity', 'discovery', ARRAY['qualified']),
  ('disqualified', 'discovery', ARRAY['disqualif', 'not qualified', 'unqualified']),
  ('nurture', 'discovery', ARRAY['nurture', 'follow up', 'follow-up']),
  ('no_next_step_ghosted', 'discovery', ARRAY['ghost', 'no next step'])
) AS v(key, offered_at, words)
WHERE i.list = 'call_outcome' AND i.key = v.key AND i.offered_at IS NULL AND i.dialer_words = '{}';

UPDATE option_list_items SET voicemail_words = ARRAY[
  'leave a message', 'leave your message', 'leave your name', 'after the tone', 'after the beep', 'at the tone',
  'at the sound of the tone', 'you''ve reached', 'you have reached', 'record your message', 'voicemail', 'voice mail',
  'mailbox', 'unable to take your call', 'can''t take your call', 'cannot take your call',
  'not available to take your call', 'please leave']
WHERE list = 'call_outcome' AND key = 'no_answer' AND role = 'no_contact' AND voicemail_words = '{}';
