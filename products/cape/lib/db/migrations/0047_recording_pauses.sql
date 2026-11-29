-- Cape Calls — 0047: the "sensitive details" recording pause (plan 04 Phase 3, stage 5d; `05` v3 §5.6 RC-12/RC-14,
-- FX-7/FX-9; `00` §5 safety rule 4; founder decision D2/D13 — a sensitive-details pause, never "PCI compliant").
--
-- One `recording_pauses` row per pause of a call's recording, the whole story of it:
--   asked (`pause_requested_*`) → sent → read back `paused` (`verification = verified`) …
--   …or not confirmed within 5 s, or confirmed only while an earlier Resume was still unresolved (`unverified`: the
--   agent is told not to take card details and the lead is alerted — ruling 21, fail closed);
--   and closed only by a person's Resume (read back `in-progress`) or by the call ending. No timer, no transfer, no
--   hold, no re-attach and no hold cap resumes it (rule 4): at the limit the agent is prompted and the lead alerted.
--
--  1. `recording_pauses`: the requester of each side (session and user), the commands and their confirmations on our
--     clock, the limit's prompts and the lead's alert, and where the import found the gap in the file
--     (`file_from_ms`/`file_to_ms`, `found_in_file`: `found` — a run of silence on both channels where the pause was;
--     `estimated` — the provider cut the gap out, so only its splice point is known; `not-found` — the segment was
--     quarantined). One open pause per recording.
--  2. `recording_policies.pause_limit_seconds` (plan 04 §7: 180 s, an admin may set 30–900).
--  3. `recording_segments.import_state` already has `quarantined` (0006): a segment whose pause the import could not
--     find is kept, heard by admins only, and never sent to AI.
--  4. Two more reasons a call is kept from AI: `pause_unverified` (a pause on the call was never proven — the whole
--     segment stays away) and `pause_not_found` (a pause the import could not place in the file).

CREATE TABLE recording_pauses (
  id text PRIMARY KEY, -- rps_
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  interaction_id text NOT NULL,
  recording_id text NOT NULL REFERENCES recordings(id) ON DELETE RESTRICT,
  segment_id text NOT NULL REFERENCES recording_segments(id) ON DELETE RESTRICT,
  pause_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  pause_agent_session_id text NOT NULL REFERENCES agent_sessions(id) ON DELETE RESTRICT,
  pause_requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  pause_command_id text NOT NULL,
  -- When the CURRENT pause command was asked for (its 5 s to be read back run from here). Equal to
  -- `pause_requested_at` unless the agent pressed Pause again on this pause (after a Resume she sent, or on an
  -- unverified pause): the span still starts at `pause_requested_at`.
  pause_asked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- When the provider's read-back first showed `paused` (our clock). Verified needs it; unverified may have it (a read
  -- that came while an earlier Resume was still unresolved proves nothing about what that Resume does later).
  pause_confirmed_at timestamptz,
  verification text NOT NULL DEFAULT 'pending',
  verified_at timestamptz,
  unverified_at timestamptz,
  unverified_reason text,
  resume_user_id text REFERENCES users(id) ON DELETE RESTRICT,
  resume_agent_session_id text REFERENCES agent_sessions(id) ON DELETE RESTRICT,
  resume_requested_at timestamptz,
  resume_command_id text,
  resume_confirmed_at timestamptz,
  -- A Resume pressed before the pause was ever sent: the pause is withdrawn, nothing was sent either way.
  withdrawn boolean NOT NULL DEFAULT false,
  closed_at timestamptz,
  close_reason text,
  limit_seconds integer NOT NULL,
  limit_prompts integer NOT NULL DEFAULT 0,
  limit_prompted_at timestamptz,
  lead_alerted_at timestamptz,
  -- The last provider read the verification pass made of this pause (it reads at most once a second).
  last_read_at timestamptz,
  file_from_ms integer,
  file_to_ms integer,
  found_in_file text,
  CONSTRAINT recording_pauses_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
    REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT,
  CONSTRAINT recording_pauses_verification CHECK (verification IN ('pending', 'verified', 'unverified')),
  -- `IS NOT NULL` on both sides: a CHECK that evaluates to NULL passes, so every implication is spelt with booleans.
  CONSTRAINT recording_pauses_verified_confirmed CHECK (verification <> 'verified' OR (pause_confirmed_at IS NOT NULL AND verified_at IS NOT NULL)),
  CONSTRAINT recording_pauses_unverified_reason CHECK ((verification = 'unverified') = (unverified_reason IS NOT NULL AND unverified_at IS NOT NULL)),
  CONSTRAINT recording_pauses_unverified_reason_values CHECK (unverified_reason IS NULL
    OR unverified_reason IN ('not_confirmed', 'resume_unresolved', 'read_disagrees')),
  CONSTRAINT recording_pauses_closed CHECK ((closed_at IS NULL) = (close_reason IS NULL)),
  CONSTRAINT recording_pauses_close_reason CHECK (close_reason IS NULL OR close_reason IN ('resumed', 'call-ended')),
  -- Only a person's Resume closes a pause as resumed, and only once it was read back (or the pause was withdrawn unsent).
  CONSTRAINT recording_pauses_resumed_by_a_person CHECK (close_reason IS DISTINCT FROM 'resumed'
    OR (resume_user_id IS NOT NULL AND resume_requested_at IS NOT NULL AND (resume_confirmed_at IS NOT NULL OR withdrawn))),
  CONSTRAINT recording_pauses_resume_whole CHECK ((resume_requested_at IS NULL) = (resume_user_id IS NULL AND resume_agent_session_id IS NULL)),
  CONSTRAINT recording_pauses_limit CHECK (limit_seconds BETWEEN 1 AND 900 AND limit_prompts >= 0),
  CONSTRAINT recording_pauses_found CHECK (found_in_file IS NULL OR found_in_file IN ('found', 'estimated', 'not-found')),
  CONSTRAINT recording_pauses_found_has_offsets CHECK (found_in_file IS NULL OR found_in_file = 'not-found'
    OR (file_from_ms IS NOT NULL AND file_to_ms IS NOT NULL AND file_from_ms >= 0 AND file_to_ms >= file_from_ms))
);
CREATE UNIQUE INDEX recording_pauses_one_open_idx ON recording_pauses (recording_id) WHERE closed_at IS NULL;
CREATE INDEX recording_pauses_interaction_idx ON recording_pauses (interaction_id, pause_requested_at);

ALTER TABLE recording_policies ADD COLUMN pause_limit_seconds integer NOT NULL DEFAULT 180;
ALTER TABLE recording_policies ADD CONSTRAINT recording_policies_pause_limit CHECK (pause_limit_seconds BETWEEN 30 AND 900);

ALTER TABLE call_ai DROP CONSTRAINT call_ai_reason;
ALTER TABLE call_ai ADD CONSTRAINT call_ai_reason CHECK (excluded_reason IS NULL OR excluded_reason IN ('ai_off', 'number_off', 'queue_off',
  'recording_failed', 'attribution_suspect', 'refusal_unverified', 'no_channel_identity', 'paused', 'card_details',
  'never_send', 'too_little_speech', 'budget_exhausted', 'route_not_pinned', 'audio_deleted', 'backups_not_safe',
  'pause_unverified', 'pause_not_found'));
