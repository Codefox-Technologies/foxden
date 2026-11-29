-- Documents and decisions on the client's record (21 Oct 2026: "one place
-- where everything from a client is saved"; the design is
-- docs/2026-10-21-one-client-record.md, sections 3.1 to 3.3 and 4).
--
-- documents          what we made, what they gave us, what we sent. A company
--                    always; a deal when it is about one. RESTRICT on the
--                    company, so a merge that forgot to move them fails rather
--                    than deleting a client's files; SET NULL on the deal, so
--                    deleting a deal keeps them.
-- document_versions  each version's file (on the uploads volume, under
--                    documents/) or its text as given, its checksum, and the
--                    text extracted from it IN FULL (TOASTed, never cut: a read
--                    is windowed, the store is not). credential_findings is
--                    what the arrival scan found (kind and line, never the
--                    secret), and why such a document is confidential.
-- document_sends     each time a version went to somebody: who, by what route,
--                    who sent it, when, and the timeline line it wrote.
--                    `recipient` keeps the name or address as it was, so a
--                    contact deleted later leaves the send readable.
-- decisions          what a person decided that no fact settles, on topics
--                    from the decision_topic picklist, for a deal, a company
--                    or every client (global); a later decision on a topic
--                    replaces the earlier one on the same record and scope,
--                    which is kept with superseded_by. A decision with
--                    superseded_at set is no longer current: replaced, or
--                    retired with its deal (the trigger below).
--
-- Every text column that must hold something is NOT NULL as well as CHECKed,
-- because a CHECK on a NULL value passes. Kinds and topics are picklist slugs
-- (modules/settings/picklists.ts), so the shape is checked here and the list in
-- the service, where an instance edits it.
--
-- picklist_options gains the two lists, and `cumulative`: whether decisions on
-- a topic stand together rather than the latest replacing the rest (several
-- "never say" lines are all in force at once). NULL reads as shipped.
--
-- New tables take no lock on existing ones beyond the foreign keys' brief
-- share locks; the picklist CHECK is swapped on a table of a few dozen rows.
--
-- Rolling the image back and keeping the database (what the updater does when
-- a deploy fails after this ran): the older image does not know these tables
-- and never reads them, and everything it does works as before with one
-- exception, on purpose: merging away a company that holds a document or a
-- decision fails on the RESTRICT foreign keys and the merge rolls back whole,
-- so nothing is lost; it works again once this image is back.
--
-- To undo on a test database, in this order (the picklist rows first, or the
-- old CHECK refuses to come back, and the migration row last, so the runner
-- applies this file again):
--   DELETE FROM picklist_options WHERE list IN ('document_kind', 'decision_topic');
--   DELETE FROM app_settings WHERE key IN ('document_kinds', 'decision_topics', 'confidential_documents_visible_to');
--   DROP TABLE document_sends, decisions, document_versions, documents CASCADE;
--   DROP FUNCTION decisions_retire_with_their_deal();
--   ALTER TABLE picklist_options DROP COLUMN cumulative,
--     DROP CONSTRAINT picklist_options_list_check,
--     ADD CONSTRAINT picklist_options_list_check CHECK (list IN ('lead_source', 'company_size'));
--   DELETE FROM schema_migrations WHERE name = '0141_client_documents_and_decisions.sql';
-- Production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

CREATE TABLE documents (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  deal_id text REFERENCES deals(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind ~ '^[a-z0-9_]{1,40}$'),
  -- The kind was guessed from the file, its name or its text, not chosen.
  kind_inferred boolean NOT NULL DEFAULT false,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  audience text NOT NULL DEFAULT 'internal' CHECK (audience IN ('internal', 'client')),
  confidential boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'sent', 'received', 'retired')),
  approved_version_id text,
  -- The last version number handed out; bumped under the row lock, so two
  -- versions written at once cannot both be version 3.
  version_count integer NOT NULL DEFAULT 0 CHECK (version_count >= 0),
  source text CHECK (char_length(source) BETWEEN 1 AND 1000),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX documents_company_idx ON documents (company_id, updated_at DESC);
CREATE INDEX documents_deal_idx ON documents (deal_id, updated_at DESC) WHERE deal_id IS NOT NULL;
-- One living profile per company: the system kind the company page draws first.
CREATE UNIQUE INDEX documents_one_profile ON documents (company_id) WHERE kind = 'profile' AND status <> 'retired';

CREATE TABLE document_versions (
  id text PRIMARY KEY,
  document_id text NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version >= 1),
  content_type text NOT NULL CHECK (char_length(content_type) BETWEEN 1 AND 200),
  -- For display and the download's name only; never a path on disk.
  file_name text CHECK (char_length(file_name) BETWEEN 1 AND 200),
  -- NULL for text given inline, which lives only in `text`.
  store_key text CHECK (store_key ~ '^documents/[a-z0-9_]+/[a-z0-9_]+$'),
  size_bytes integer NOT NULL CHECK (size_bytes >= 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- How `text` was got: given as text, read from a PDF, a DOCX or a text file,
  -- or none (an image, a scanned PDF: nothing in the suite does OCR yet).
  extraction text NOT NULL CHECK (extraction IN ('given', 'pdf', 'docx', 'text', 'none')),
  text text NOT NULL DEFAULT '',
  text_chars integer GENERATED ALWAYS AS (char_length(text)) STORED,
  -- The text is capped (ten million characters) and was cut there; the file is whole.
  text_truncated boolean NOT NULL DEFAULT false,
  -- Why there is less text than the file holds, in a sentence: cut at the cap,
  -- or unreadable (out of memory or time, or damaged).
  extraction_note text CHECK (char_length(extraction_note) BETWEEN 1 AND 500),
  -- What the arrival scan found (kind and line); each value is replaced by a
  -- marker in `text`, and the file stays as uploaded.
  credential_findings jsonb CHECK (jsonb_typeof(credential_findings) = 'array'),
  note text CHECK (char_length(note) BETWEEN 1 AND 2000),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT document_versions_number_key UNIQUE (document_id, version)
);

ALTER TABLE documents
  ADD CONSTRAINT documents_approved_version_fkey
  FOREIGN KEY (approved_version_id) REFERENCES document_versions(id) ON DELETE SET NULL;

CREATE TABLE document_sends (
  id text PRIMARY KEY,
  document_id text NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id text NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('email', 'data_room', 'messaging', 'in_person', 'other')),
  contact_id text REFERENCES contacts(id) ON DELETE SET NULL,
  email text CHECK (email ~ '^[^[:space:]@]+@[^[:space:]@]+$' AND char_length(email) <= 320),
  recipient text NOT NULL CHECK (char_length(btrim(recipient)) BETWEEN 1 AND 320),
  sent_by text REFERENCES users(id) ON DELETE SET NULL,
  sent_at timestamptz NOT NULL,
  activity_id text REFERENCES activities(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX document_sends_document_idx ON document_sends (document_id, sent_at DESC);
CREATE INDEX document_sends_contact_idx ON document_sends (contact_id) WHERE contact_id IS NOT NULL;

CREATE TABLE decisions (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  deal_id text REFERENCES deals(id) ON DELETE SET NULL,
  -- global: applies to every client, wherever it was recorded.
  scope text NOT NULL CHECK (scope IN ('deal', 'company', 'global')),
  topics text[] NOT NULL CHECK (
    cardinality(topics) BETWEEN 1 AND 10
    AND array_position(topics, NULL) IS NULL
    AND array_to_string(topics, ',') ~ '^[a-z0-9_]{1,40}(,[a-z0-9_]{1,40})*$'
  ),
  decision text NOT NULL CHECK (char_length(btrim(decision)) BETWEEN 1 AND 4000),
  reason text CHECK (char_length(reason) BETWEEN 1 AND 4000),
  -- The person who decided: a member when the name is one, else as given.
  decided_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
  decided_by_name text NOT NULL CHECK (char_length(btrim(decided_by_name)) BETWEEN 1 AND 200),
  decided_at timestamptz NOT NULL,
  source text CHECK (char_length(source) BETWEEN 1 AND 1000),
  recorded_by text REFERENCES users(id) ON DELETE SET NULL,
  superseded_by text REFERENCES decisions(id) ON DELETE SET NULL,
  superseded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX decisions_company_idx ON decisions (company_id, decided_at DESC);
CREATE INDEX decisions_deal_idx ON decisions (deal_id, decided_at DESC) WHERE deal_id IS NOT NULL;
CREATE INDEX decisions_global_idx ON decisions (decided_at DESC) WHERE scope = 'global';

-- A deal decision is about that deal, so it goes with it: when the deal is
-- deleted (directly, or by a cascade from its contact) its decisions stop
-- being current and are kept as history, rather than turning into company
-- decisions that would apply its price or its team to the client's other
-- deals. A trigger rather than code because the foreign key's SET NULL is
-- the one place every deletion path meets; it fires as an UPDATE of deal_id.
CREATE FUNCTION decisions_retire_with_their_deal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.deal_id IS NULL AND OLD.deal_id IS NOT NULL AND NEW.scope = 'deal' AND NEW.superseded_at IS NULL THEN
    NEW.superseded_at := now();
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER decisions_retire_with_their_deal
  BEFORE UPDATE OF deal_id ON decisions
  FOR EACH ROW EXECUTE FUNCTION decisions_retire_with_their_deal();

ALTER TABLE picklist_options
  DROP CONSTRAINT picklist_options_list_check,
  ADD CONSTRAINT picklist_options_list_check
    CHECK (list IN ('lead_source', 'company_size', 'document_kind', 'decision_topic')),
  ADD COLUMN cumulative boolean;
