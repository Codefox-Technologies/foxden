-- Cape Calls — 0051: stage 5d's review fixes (the "sensitive details" recording pause; `EC-build/5d-recording-pause/REVIEW.md`).
--
--  1. C1 — a pause the provider undid stays marked. `first_confirmed_at` is the first read that ever showed the pause
--     (never cleared: the import measures the paused stretch from it); `undone_at` / `undone_count` say a Resume took effect
--     inside the pause, or the provider recorded again on its own — never cleared by Pause again, and such a pause's
--     segment is held for review (admins only, never AI), never a clean gap. `auto_repauses` counts the engine's automatic
--     re-pauses after an undo (orchestrator ruling, capped at 3 a pause).
--  2. I3 — what is cut from AI for each placed pause (`cut_from_ms` / `cut_to_ms`, file ms): from its first confirmation
--     − 3 s to its Resume's confirmation + 3 s, on both channels, and never less than the run found; and, where the
--     provider cut the gap out, its length (`gap_length_ms`, so a hold after the splice lands where the file has it, M9).
--  3. I5 — an admin's "Release from review" of a quarantined segment: who, when and why (the access log has it too).
ALTER TABLE recording_pauses ADD COLUMN first_confirmed_at timestamptz;
ALTER TABLE recording_pauses ADD COLUMN undone_at timestamptz;
ALTER TABLE recording_pauses ADD COLUMN undone_count integer NOT NULL DEFAULT 0;
ALTER TABLE recording_pauses ADD COLUMN auto_repauses integer NOT NULL DEFAULT 0;
ALTER TABLE recording_pauses ADD COLUMN cut_from_ms integer;
ALTER TABLE recording_pauses ADD COLUMN cut_to_ms integer;
ALTER TABLE recording_pauses ADD COLUMN gap_length_ms integer;
UPDATE recording_pauses SET first_confirmed_at = pause_confirmed_at WHERE first_confirmed_at IS NULL AND pause_confirmed_at IS NOT NULL;
-- A CHECK that evaluates to NULL passes, so each is spelt with IS [NOT] NULL.
ALTER TABLE recording_pauses ADD CONSTRAINT recording_pauses_undone CHECK ((undone_at IS NULL) = (undone_count = 0) AND auto_repauses >= 0);
ALTER TABLE recording_pauses ADD CONSTRAINT recording_pauses_verified_first CHECK (verification <> 'verified' OR first_confirmed_at IS NOT NULL);
ALTER TABLE recording_pauses ADD CONSTRAINT recording_pauses_cut CHECK ((cut_from_ms IS NULL) = (cut_to_ms IS NULL)
  AND (cut_from_ms IS NULL OR (cut_from_ms >= 0 AND cut_to_ms >= cut_from_ms)) AND (gap_length_ms IS NULL OR gap_length_ms >= 0));

ALTER TABLE recording_segments ADD COLUMN released_at timestamptz;
ALTER TABLE recording_segments ADD COLUMN released_by text REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE recording_segments ADD COLUMN release_reason text;
ALTER TABLE recording_segments ADD CONSTRAINT recording_segments_release_whole CHECK ((released_at IS NULL) = (released_by IS NULL)
  AND (released_at IS NULL) = (release_reason IS NULL) AND (release_reason IS NULL OR char_length(btrim(release_reason)) BETWEEN 1 AND 500));
