-- 0042_knowledge_original_store: a knowledge version's original file leaves its row. The suite keeps every file's
-- bytes in one store (Library on a linked box, this product's own volume alone: lib/storage), and until now a
-- version's original was the one file kept as bytea beside it. From here a new version is written to the store under
-- the one key `knowledge-originals/<version id>` and its row names that key; a row from before keeps its bytes until
-- the worker has moved them (lib/knowledge/originals.ts), which empties `original` and sets `original_key` in the same
-- UPDATE, so a file is never in neither place.
--
-- A row holds its original in exactly one of the two, and the key is never a free choice. `original` stays, nullable:
-- it is dropped by a later migration, once no install has a row with bytes left in it.
ALTER TABLE knowledge_versions ALTER COLUMN original DROP NOT NULL;
ALTER TABLE knowledge_versions ADD COLUMN original_key text;
ALTER TABLE knowledge_versions ADD CONSTRAINT knowledge_versions_original_place_check
  CHECK ((original IS NULL) <> (original_key IS NULL));
ALTER TABLE knowledge_versions ADD CONSTRAINT knowledge_versions_original_key_check
  CHECK (original_key IS NULL OR original_key = 'knowledge-originals/' || id::text);

-- The version stays immutable. One more change is let through, and only that one: the move of an original out of
-- its row, which alters nothing a reader sees (the same bytes under the same digest) and no state or period.
CREATE OR REPLACE FUNCTION protect_knowledge_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Knowledge versions are immutable';
  END IF;
  IF ROW(NEW.id, NEW.source_id, NEW.number, NEW.title, NEW.audience, NEW.filename,
      NEW.media_type, NEW.byte_length, NEW.sha256, NEW.extracted_text, NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id, OLD.source_id, OLD.number, OLD.title, OLD.audience, OLD.filename,
      OLD.media_type, OLD.byte_length, OLD.sha256, OLD.extracted_text, OLD.created_at) THEN
    RAISE EXCEPTION 'Knowledge content is immutable; import a new version';
  END IF;
  IF ROW(NEW.original, NEW.original_key) IS DISTINCT FROM ROW(OLD.original, OLD.original_key) THEN
    IF OLD.original IS NULL OR NEW.original IS NOT NULL OR NEW.original_key IS NULL
      OR ROW(NEW.state, NEW.effective_from, NEW.effective_until, NEW.published_at)
        IS DISTINCT FROM ROW(OLD.state, OLD.effective_from, OLD.effective_until, OLD.published_at) THEN
      RAISE EXCEPTION 'Knowledge content is immutable; import a new version';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.state IN ('withdrawn', 'superseded') OR
    NOT ((OLD.state = 'draft' AND NEW.state IN ('published', 'withdrawn')) OR
         (OLD.state = 'published' AND NEW.state IN ('withdrawn', 'superseded'))) THEN
    RAISE EXCEPTION 'Invalid knowledge state transition';
  END IF;
  IF OLD.state <> 'draft' AND ROW(NEW.effective_from, NEW.effective_until, NEW.published_at)
    IS DISTINCT FROM ROW(OLD.effective_from, OLD.effective_until, OLD.published_at) THEN
    RAISE EXCEPTION 'Published knowledge period is immutable';
  END IF;
  RETURN NEW;
END;
$$;
