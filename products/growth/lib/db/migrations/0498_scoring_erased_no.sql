-- Scoring (review M2): a person's "Stop scoring my activity" outlives their erase, kept at their address as their no to
-- ads and their stop to joining visits are (0239's erased_noes, a key of the address, never the address), so the same
-- address made again is not scored, sent to Fennec or carried into a score journey against the no they gave.
ALTER TABLE erased_noes ADD COLUMN score_stopped boolean NOT NULL DEFAULT false;
