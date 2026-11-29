-- Cape Calls — 0068: retention reads its candidates through an index (full review: database C1, M8).
--
-- The wrap-up-note sweep (0067) found due notes by joining every kept note to its call and filtering on the call's
-- start plus the tenant's retention days, which no index can serve: a pass read every kept note, and it did so inside
-- an engine decision. The sweep now runs outside any decision and asks this index first — kept notes older than the
-- shortest retention in force — and re-checks each candidate against its own tenant's days and legal hold.
--
-- The recording sweep's `due` select had the same shape (M8): every live segment, every ten minutes. It now bounds
-- itself the same way, through the second index.

CREATE INDEX wrapup_notes_kept_age_idx ON wrapup_notes (created_at, event_id) WHERE note IS NOT NULL;
CREATE INDEX recording_segments_kept_age_idx ON recording_segments (created_at) WHERE deleted_at IS NULL AND storage_key IS NOT NULL;
