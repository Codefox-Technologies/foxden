-- Cape Calls — 0055: stage 5e review fixes (13 Oct 2026). The record may only claim what the provider has proven.
--
--  1. Two new reasons a supervision ends: `mode_unproven` (the lead's line could not be proven muted — read back as a
--     louder mode than asked, or a Listen never proven — so her leg is ended) and `lead_busy` (she went Available in
--     the console, or a console session of hers took calls, mid-session).
--  2. The one-coach rule counts the mode the provider PROVED as well as the mode asked (review M8): a step back from
--     whisper or barge that is not yet proven still holds the call's one coaching place.
--  3. `captures_whisper` on `telnyx-b-customer-leg` goes back to `unknown` (review M3): 0050 declared `no` from the
--     topology, but the plan asks for harness evidence (the `supervise` hear-matrix, channel 2). Unknown is shown as
--     unknown, never as "not in the recording".

ALTER TABLE supervisions DROP CONSTRAINT supervisions_end_reason_check;
ALTER TABLE supervisions ADD CONSTRAINT supervisions_end_reason_check CHECK (end_reason IS NULL OR end_reason IN ('stopped', 'call-ended', 'lead-left',
  'scope_recheck', 'external_transfer', 'sensitive_pause', 'superseded', 'join_failed', 'mode_unproven', 'lead_busy'));

DROP INDEX supervisions_one_coach_per_call_idx;
CREATE UNIQUE INDEX supervisions_one_coach_per_call_idx ON supervisions (interaction_id)
  WHERE ended_at IS NULL AND (mode IN ('whisper', 'barge') OR applied_mode IN ('whisper', 'barge'));

UPDATE recording_profiles SET captures_whisper = 'unknown' WHERE id = 'telnyx-b-customer-leg' AND captures_whisper = 'no';
