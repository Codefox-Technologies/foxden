-- The sync (lib/paid/sync.ts, DESIGN 5.5 and 5.6).
--
-- One run per destination at a time: a run claims its destination (state 'sending') and says when it started, so a
-- run whose worker died is taken over once it is a quarter of an hour old, and never sooner.
ALTER TABLE ad_audience_destinations ADD COLUMN sync_started_at timestamptz;

-- The tick's cursor over Do not mail entries, no answers and archives since it last looked (with ten minutes' overlap
-- for a transaction still open), so a person leaves every destination within five minutes without the tick reading
-- every row.
ALTER TABLE ad_settings ADD COLUMN removal_cursor_at timestamptz;

-- An erased contact's rows keep only what the platform needs to remove them (the hashes), never the contact's id:
-- marked to remove, the id taken out of the row's key, and deleted once the platform confirmed the removal.
CREATE FUNCTION ad_audience_people_forget() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE ad_audience_people
     SET member_key = 'erased-' || substr(md5(random()::text || clock_timestamp()::text || member_key), 1, 20),
         contact_id = NULL,
         removing = true,
         removing_since = coalesce(removing_since, now())
   WHERE contact_id = OLD.id;
  RETURN OLD;
END
$$;
CREATE TRIGGER contacts_forget_ad_people BEFORE DELETE ON contacts FOR EACH ROW EXECUTE FUNCTION ad_audience_people_forget();
