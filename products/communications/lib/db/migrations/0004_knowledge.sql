ALTER TABLE inboxes ADD COLUMN knowledge_revision integer NOT NULL DEFAULT 0 CHECK (knowledge_revision >= 0);

CREATE TABLE knowledge_sources (
  id uuid PRIMARY KEY,
  inbox_id uuid NOT NULL REFERENCES inboxes(id),
  revision integer NOT NULL CHECK (revision >= 1),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX knowledge_sources_inbox_idx ON knowledge_sources(inbox_id, id);

CREATE TABLE knowledge_versions (
  id uuid PRIMARY KEY,
  source_id uuid NOT NULL REFERENCES knowledge_sources(id),
  number integer NOT NULL CHECK (number >= 1),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  audience text NOT NULL CHECK (audience IN ('external', 'internal')),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'published', 'withdrawn', 'superseded')),
  effective_from timestamptz,
  effective_until timestamptz,
  filename text NOT NULL,
  media_type text NOT NULL,
  byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 5242880),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  original bytea NOT NULL CHECK (octet_length(original) = byte_length),
  extracted_text text NOT NULL CHECK (char_length(extracted_text) BETWEEN 1 AND 200000),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  UNIQUE (source_id, number),
  CHECK (effective_until IS NULL OR (effective_from IS NOT NULL AND effective_until > effective_from)),
  CHECK (state NOT IN ('published', 'superseded') OR (effective_from IS NOT NULL AND published_at IS NOT NULL))
);
CREATE UNIQUE INDEX knowledge_one_published_idx ON knowledge_versions(source_id) WHERE state = 'published';

CREATE TABLE knowledge_chunks (
  id uuid PRIMARY KEY,
  version_id uuid NOT NULL REFERENCES knowledge_versions(id),
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  page integer CHECK (page BETWEEN 1 AND 50),
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 1200),
  search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', text)) STORED,
  UNIQUE (version_id, ordinal)
);
CREATE INDEX knowledge_chunks_search_idx ON knowledge_chunks USING gin(search_vector);

CREATE TABLE knowledge_events (
  id uuid PRIMARY KEY,
  source_id uuid NOT NULL REFERENCES knowledge_sources(id),
  version_id uuid NOT NULL REFERENCES knowledge_versions(id),
  actor_user_id uuid NOT NULL REFERENCES users(id),
  state text NOT NULL CHECK (state IN ('draft', 'published', 'withdrawn', 'superseded')),
  effective_from timestamptz,
  effective_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX knowledge_events_source_idx ON knowledge_events(source_id, created_at);

CREATE FUNCTION protect_knowledge_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Knowledge versions are immutable';
  END IF;
  IF ROW(NEW.id, NEW.source_id, NEW.number, NEW.title, NEW.audience, NEW.filename,
      NEW.media_type, NEW.byte_length, NEW.sha256, NEW.original, NEW.extracted_text, NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id, OLD.source_id, OLD.number, OLD.title, OLD.audience, OLD.filename,
      OLD.media_type, OLD.byte_length, OLD.sha256, OLD.original, OLD.extracted_text, OLD.created_at) THEN
    RAISE EXCEPTION 'Knowledge content is immutable; import a new version';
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
CREATE TRIGGER knowledge_version_immutable BEFORE UPDATE OR DELETE ON knowledge_versions
  FOR EACH ROW EXECUTE FUNCTION protect_knowledge_version();

CREATE FUNCTION protect_knowledge_chunk() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Knowledge chunks are immutable'; END IF;
  IF NOT EXISTS (SELECT 1 FROM knowledge_versions WHERE id = NEW.version_id AND state = 'draft') THEN
    RAISE EXCEPTION 'Chunks require a draft version';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER knowledge_chunk_immutable BEFORE INSERT OR UPDATE OR DELETE ON knowledge_chunks
  FOR EACH ROW EXECUTE FUNCTION protect_knowledge_chunk();
