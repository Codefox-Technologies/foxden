-- Cape Calls — 0054: stages 7c–7e's review fixes (`EC-build/7c-ai-summaries/REVIEW.md`).
--
--  1. I-2 (D18) — a deleted analysis keeps no flag either. The model's flags (`vulnerable_customer`, `complaint`, …) are
--     model-derived personal data about the caller, and they go with the recording, as its summary, hint and follow-up
--     already do. Analyses retention already took lose theirs here.
--  2. M-5 — a recording an admin released from review is never sent to AI, whatever its pauses say: its own exclusion,
--     `held_for_review`, instead of resting on the pause that kept it held still reading "not found".
UPDATE call_analyses SET flags = '{}' WHERE deleted_at IS NOT NULL AND cardinality(flags) > 0;
ALTER TABLE call_analyses DROP CONSTRAINT call_analyses_deleted_bare;
ALTER TABLE call_analyses ADD CONSTRAINT call_analyses_deleted_bare
  CHECK (deleted_at IS NULL OR (follow_up IS NULL AND suggested_outcome IS NULL AND cardinality(flags) = 0));

ALTER TABLE call_ai DROP CONSTRAINT call_ai_reason;
ALTER TABLE call_ai ADD CONSTRAINT call_ai_reason CHECK (excluded_reason IS NULL OR excluded_reason IN ('ai_off', 'number_off', 'queue_off',
  'recording_failed', 'attribution_suspect', 'refusal_unverified', 'no_channel_identity', 'paused', 'card_details',
  'never_send', 'too_little_speech', 'budget_exhausted', 'route_not_pinned', 'audio_deleted', 'backups_not_safe',
  'pause_unverified', 'pause_not_found', 'held_for_review'));
