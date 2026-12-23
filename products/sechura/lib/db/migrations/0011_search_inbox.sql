-- Sechura Work — 0011: search, the notifications inbox and email digests (PRD C14).
--
-- SEARCH. Records live in one table per object type (ruling 57), so a global
-- search can't be one index scan over one table. `search_doc` is a shared
-- index table: one row per (record, searchable slot), where a slot is the
-- title (field_id NULL) or one text-family field. The write hook
-- (lib/core/search/sync.ts) keeps it in step inside every record command's
-- transaction; a conversion re-indexes the converted field.
--
-- Why a shared table and not a tsvector column per type table:
--   * one GIN index answers the cross-board, cross-type box in one scan;
--   * matching and snippets can be restricted to the fields the reader may
--     see (field ids are data here), which one per-record tsvector can't do
--     once field rules or computed-field provenance hide some fields;
--   * adding or converting a field needs no DDL on the record tables.
-- Access is NEVER stored here: every query joins back to the type table and
-- ANDs recordReadPredicate, so a board going private hides results at once.
--
-- Tokenising is one SQL function used for both documents and queries, so the
-- two always agree: the text is first normalise()d (lib/core/normalise.ts —
-- NFKC, case fold, accent strip) and then split on non-alphanumerics.

CREATE FUNCTION sechura_search_prep(t text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT btrim(regexp_replace(t, '[^[:alnum:]]+', ' ', 'g')) $$;

CREATE FUNCTION sechura_search_vector(normalised text) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT to_tsvector('simple', sechura_search_prep(normalised)) $$;

-- Every word must match, each as a prefix (type-ahead). NULL for no words.
CREATE FUNCTION sechura_search_query(normalised text) RETURNS tsquery
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$
    SELECT CASE WHEN p = '' THEN NULL ELSE
      to_tsquery('simple', (SELECT string_agg(quote_literal(w) || ':*', ' & ') FROM regexp_split_to_table(p, ' ') w))
    END
    FROM (SELECT sechura_search_prep(normalised) AS p) x
  $$;

CREATE TABLE search_doc (
  record_id       uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  field_id        uuid REFERENCES field(id) ON DELETE CASCADE,   -- NULL = the title
  workspace_id    uuid NOT NULL REFERENCES workspace(id),
  object_type_id  uuid NOT NULL REFERENCES object_type(id),
  body            text NOT NULL,                                  -- display text, for snippets
  tsv             tsvector NOT NULL
);
CREATE UNIQUE INDEX search_doc_slot_uq ON search_doc (record_id, field_id) NULLS NOT DISTINCT;
CREATE INDEX search_doc_tsv_idx ON search_doc USING gin (tsv);
CREATE INDEX search_doc_field_idx ON search_doc (field_id) WHERE field_id IS NOT NULL;

-- Backfill what already exists: titles, and every text-family field (those
-- with a normalised n_ column). Long text beyond the n_ clamp (600 code
-- points) is indexed in full on its next write.
DO $$
DECLARE t record; f record;
BEGIN
  FOR t IN SELECT ot.id, ot.table_name FROM object_type ot
           WHERE EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = ot.table_name) LOOP
    EXECUTE format(
      'INSERT INTO search_doc (record_id, field_id, workspace_id, object_type_id, body, tsv)
       SELECT r.id, NULL, r.workspace_id, %L::uuid, r.title, sechura_search_vector(r.title_norm) FROM %I r',
      t.id, t.table_name);
    FOR f IN SELECT fl.id, fl.column_name FROM field fl
             WHERE fl.object_type_id = t.id AND fl.dropped_at IS NULL AND fl.column_name IS NOT NULL
               AND EXISTS (SELECT 1 FROM information_schema.columns c
                           WHERE c.table_schema = 'public' AND c.table_name = t.table_name
                             AND c.column_name = 'n_' || substr(fl.column_name, 3)) LOOP
      EXECUTE format(
        'INSERT INTO search_doc (record_id, field_id, workspace_id, object_type_id, body, tsv)
         SELECT r.id, %L::uuid, r.workspace_id, %L::uuid, r.%I, sechura_search_vector(r.%I)
         FROM %I r WHERE r.%I IS NOT NULL AND r.%I <> %L',
        f.id, t.id, f.column_name, 'n_' || substr(f.column_name, 3), t.table_name, f.column_name, f.column_name, '');
    END LOOP;
  END LOOP;
END $$;

-- INBOX. Lane C writes notifications; the inbox adds the archived state.
-- read_at NULL = unread; archived_at set = archived (archiving also reads it).
ALTER TABLE notification ADD COLUMN archived_at timestamptz;
CREATE INDEX notification_unread_idx ON notification (recipient_id, id) WHERE read_at IS NULL AND archived_at IS NULL;

-- DIGESTS. Per-person frequency; no row means the default (daily). Empty
-- digests are never sent.
CREATE TABLE digest_preference (
  principal_id  uuid PRIMARY KEY REFERENCES principal(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  frequency     text NOT NULL CHECK (frequency IN ('off','daily','weekly')),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- One row per person per digest period: the claim that makes a re-run of the
-- scheduler idempotent. Email is at-most-once (PRD §8.8): a row left in
-- 'sending' by a crash is 'uncertain' and is not retried automatically.
CREATE TABLE digest_delivery (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  principal_id  uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  frequency     text NOT NULL CHECK (frequency IN ('daily','weekly')),
  period_key    text NOT NULL,                  -- 2026-09-30 (daily) or 2026-W40 (weekly), workspace time
  status        text NOT NULL CHECK (status IN ('sending','sent','empty','failed')),
  items         integer NOT NULL DEFAULT 0 CHECK (items >= 0),
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  UNIQUE (principal_id, frequency, period_key)
);
