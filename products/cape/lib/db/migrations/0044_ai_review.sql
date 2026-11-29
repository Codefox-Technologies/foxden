-- Cape Calls — 0044: stage 7b's review fixes (plan 05 A1).
--
--  1. Two more reasons a call is kept from AI: `audio_deleted` (retention took the recording while its AI work was
--     open — D18 holds, nothing is sent or kept), and `backups_not_safe` (A5 is continuous: while "Recordings backed
--     up" is red and the provider deletes its copies, nothing new is sent).
--  2. `ai_usage.cost_basis`: `billed` is what the vendor answered for; `at_most` is a request that timed out or was cut
--     off — the vendor may have billed it, so the budget counts the most it could have cost.
--  3. `job_outbox (created_at)`: Admin → AI lists jobs newest first; the AI pass now also purges finished jobs.
ALTER TABLE call_ai DROP CONSTRAINT call_ai_reason;
ALTER TABLE call_ai ADD CONSTRAINT call_ai_reason CHECK (excluded_reason IS NULL OR excluded_reason IN ('ai_off', 'number_off', 'queue_off',
  'recording_failed', 'attribution_suspect', 'refusal_unverified', 'no_channel_identity', 'paused', 'card_details',
  'never_send', 'too_little_speech', 'budget_exhausted', 'route_not_pinned', 'audio_deleted', 'backups_not_safe'));

ALTER TABLE ai_usage ADD COLUMN cost_basis text NOT NULL DEFAULT 'billed';
ALTER TABLE ai_usage ADD CONSTRAINT ai_usage_cost_basis CHECK (cost_basis IN ('billed', 'at_most'));

CREATE INDEX job_outbox_created_idx ON job_outbox (created_at);
