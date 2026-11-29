-- Library, 0074: every product's file bytes kept here (docs/2026-11-09-library-file-store.md).
--
-- A product (Corsac, Pampas, Culpeo, Fennec, and the rest as they move) writes its objects to
-- `/api/suite/objects/<key>` instead of its own disk. Each object is a name the product chose (its old storage
-- key, unchanged) pointing at a blob: the bytes are stored once, under their hash, in the same store as
-- Library's own files, so quotas aside they are backed up, swept and restored exactly as a page's file is.
--
-- `suite_objects` is a third kind of referrer beside `blob_refs`' versions and pages, so the blob mark counts
-- it: an object holds its blob as a reference does, and dropping the last one marks the blob for the sweeper
-- (lib/files/sweep.ts re-checks this table under the row lock too). Keys are per product: one product's key
-- never names another's object. No organisation: a product's keys were never per organisation either.

CREATE TABLE suite_objects (
  app           text NOT NULL CHECK (app ~ '^[a-z]{2,32}$'),
  key           text NOT NULL CHECK (length(key) BETWEEN 1 AND 512),
  hash          text NOT NULL REFERENCES blobs(hash),
  size          bigint NOT NULL CHECK (size >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app, key)
);
CREATE INDEX suite_objects_hash_idx ON suite_objects (hash);

-- 0013's tracker, now also counting objects as references.
CREATE OR REPLACE FUNCTION blob_refs_track() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE blobs SET unreferenced_since = NULL WHERE hash = NEW.hash AND unreferenced_since IS NOT NULL;
    RETURN NEW;
  END IF;
  PERFORM 1 FROM blobs WHERE hash = OLD.hash FOR NO KEY UPDATE;
  UPDATE blobs SET unreferenced_since = now()
   WHERE hash = OLD.hash
     AND NOT EXISTS (SELECT 1 FROM blob_refs WHERE hash = OLD.hash)
     AND NOT EXISTS (SELECT 1 FROM suite_objects WHERE hash = OLD.hash);
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER suite_objects_track_trg AFTER INSERT OR DELETE ON suite_objects
  FOR EACH ROW EXECUTE FUNCTION blob_refs_track();
