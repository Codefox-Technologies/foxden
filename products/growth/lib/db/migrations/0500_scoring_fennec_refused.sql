-- Scoring (review M8): since when Fennec has refused the marketing scores (unreachable, or refusing every batch), so
-- the managers are told once it has been a day; null while the scores go through.
ALTER TABLE fennec_link ADD COLUMN scores_refused_since timestamptz;
