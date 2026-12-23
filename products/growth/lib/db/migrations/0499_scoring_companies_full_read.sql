-- Scoring (review M6): the daily full read of Fennec's companies keeps its own cursor and start across runs, as
-- revenue's deals read does, so a Fennec with more companies than one run reads still finishes the round and marks
-- what it no longer has gone against the start.
ALTER TABLE fennec_link ADD COLUMN companies_full_cursor text;
ALTER TABLE fennec_link ADD COLUMN companies_full_started_at timestamptz;
