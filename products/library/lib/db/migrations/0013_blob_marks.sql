-- Library, 0013: the blob mark when references come and go at once (docs/2026-10-30-library-design.md
-- §15.3 rule 2, "clean-up waits on continuous disuse"; durability review D4 and D9, 30 Oct 2026).
--
-- 0001's `blob_refs_track` decided "was that the last reference?" in its own snapshot, and set the mark
-- only where none was set:
-- - two references dropped at once each saw the other, so neither marked the blob, and no sweep would
--   ever take its bytes (a leak);
-- - a reference dropped while another was being added saw none, and marked a blob that was referenced
--   a moment later. Nothing cleared that mark, so when the real last reference went, months on, the next
--   sweep deleted the bytes at once, under a rollback snapshot or a database restore that still named them.
--
-- Now a dropped reference first locks its blob's row, as a referrer's `holdBlob` does before it adds one
-- (lib/files/blobs.ts): the check after it runs once the other transaction has finished, and sees what
-- it committed. The mark is then set to now whenever no reference remains, whatever was there. The
-- sweeper clears a mark it finds on a referenced blob (lib/files/sweep.ts). Below, the marks the old
-- trigger got wrong are put right once. No column changes, so the drizzle mirror is unchanged.

CREATE OR REPLACE FUNCTION blob_refs_track() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE blobs SET unreferenced_since = NULL WHERE hash = NEW.hash AND unreferenced_since IS NOT NULL;
    RETURN NEW;
  END IF;
  -- Waits for whoever holds the row (a referrer, another drop) to finish: under READ COMMITTED the next
  -- statement takes a fresh snapshot, which sees what they committed.
  PERFORM 1 FROM blobs WHERE hash = OLD.hash FOR NO KEY UPDATE;
  UPDATE blobs SET unreferenced_since = now()
   WHERE hash = OLD.hash AND NOT EXISTS (SELECT 1 FROM blob_refs WHERE hash = OLD.hash);
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

-- A mark on a blob something still refers to: cleared.
UPDATE blobs b SET unreferenced_since = NULL
 WHERE unreferenced_since IS NOT NULL AND EXISTS (SELECT 1 FROM blob_refs r WHERE r.hash = b.hash);

-- A blob nothing refers to and nothing marked: marked now, so its bytes wait the whole retention period.
UPDATE blobs b SET unreferenced_since = now()
 WHERE unreferenced_since IS NULL
   AND NOT EXISTS (SELECT 1 FROM blob_refs r WHERE r.hash = b.hash)
   AND NOT EXISTS (SELECT 1 FROM versions v WHERE v.blob_hash = b.hash);
