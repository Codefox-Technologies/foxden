-- Fennec, 0229: a person's marketing score from Growth, and the companies Growth reads.
--
-- Growth (the marketing app) scores what its people do and sends each mirrored person's score over the timeline door
-- (kind "score", @codefox/shared/contracts/growth-fennec): the whole number, the name of the threshold it is in, and a
-- link to the person's score page in Growth. Fennec keeps it as four columns on the contact, written by
-- processGrowthTimeline (modules/capture/growth-timeline.ts) when the event's time is newer than the one kept, so a
-- batch that arrives late never overwrites a newer score; a score of null clears all four (the person objected, was
-- erased, or Growth turned scoring off). Nothing in Fennec computes it.
--
-- Growth's score writes are not a change to the contact for "changed since": the contacts stamp trigger (0225) now
-- leaves the four columns out of its comparison, as it leaves avatar_checked_at, so a score moving never sends the
-- contact back to Growth's mirror. The function is replaced whole, with only that added.
--
-- And Growth reads companies a page at a time in (updated_at, id) order (companiesForGrowth in
-- modules/integrations/growth/service.ts), the contacts door's keyset: the index below. A company change that does
-- not move updated_at (its test flag, a merge) is read by Growth's daily full read.
--
-- To undo on a test database:
--   DROP INDEX companies_updated_at_id_idx;
--   ALTER TABLE contacts DROP COLUMN growth_score, DROP COLUMN growth_score_band, DROP COLUMN growth_score_at, DROP COLUMN growth_score_url;
--   (and restore contacts_stamp_updated_at from 0225)
--   DELETE FROM schema_migrations WHERE name = '0229_growth_score.sql';
ALTER TABLE contacts
  ADD COLUMN growth_score integer,
  ADD COLUMN growth_score_band text,
  ADD COLUMN growth_score_at timestamptz,
  ADD COLUMN growth_score_url text;

CREATE OR REPLACE FUNCTION contacts_stamp_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was contacts;
  now_is contacts;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- The writer set the stamp itself: it stands.
    IF NEW.updated_at IS DISTINCT FROM OLD.updated_at THEN
      RETURN NEW;
    END IF;
    was := OLD;
    now_is := NEW;
    was.updated_at := NULL; now_is.updated_at := NULL;
    was.avatar_checked_at := NULL; now_is.avatar_checked_at := NULL;
    was.language_list := NULL; now_is.language_list := NULL;
    -- Growth's score (0229) is Growth's to send, never a change Growth should read back.
    was.growth_score := NULL; now_is.growth_score := NULL;
    was.growth_score_band := NULL; now_is.growth_score_band := NULL;
    was.growth_score_at := NULL; now_is.growth_score_at := NULL;
    was.growth_score_url := NULL; now_is.growth_score_url := NULL;
    -- Nothing changed: the stamp stays.
    IF was::text IS NOT DISTINCT FROM now_is::text THEN
      RETURN NEW;
    END IF;
    NEW.updated_at := clock_timestamp();
    RETURN NEW;
  END IF;
  -- An insert: the column's default (the transaction's start) becomes the moment of the write; a stamp the writer gave
  -- stands.
  IF NEW.updated_at = now() THEN
    NEW.updated_at := clock_timestamp();
  END IF;
  RETURN NEW;
END
$$;

CREATE INDEX companies_updated_at_id_idx ON companies (updated_at, id);
