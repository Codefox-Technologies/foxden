-- Sechura — 0022: document templates and rendered documents (PRD C24, §11.3).
-- Lane DOC.
--
-- A `document_template` is customer-configured content the server renders,
-- so it sits behind a trust boundary: logic-less, escaped, sanitised, and
-- rendered by a separate container with no network (renderer/). Its versions
-- are immutable; a render pins the version it used.
--
-- A `rendered_document` is immutable: re-rendering makes a new row. It
-- records the snapshot hash and the snapshot's REFERENCES (which records,
-- and which computed fields, the data came from) so a reader is shown the
-- document only if they could read everything in it (lib/documents/read.ts).
--
-- Written ONLY by lib/documents. Postgres NULL trap (spine §2): every CHECK
-- over a nullable column is written so it can never evaluate to NULL.

CREATE TABLE document_template (
  id              uuid PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspace(id),
  key             text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  -- The record type it renders for.
  object_type_id  uuid NOT NULL REFERENCES object_type(id),
  -- The newest published version (0 until the first publish).
  current_version integer NOT NULL DEFAULT 0 CHECK (current_version >= 0),
  archived_at     timestamptz,
  created_by      uuid NOT NULL REFERENCES principal(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key)
);

CREATE TABLE document_template_version (
  template_id   uuid NOT NULL REFERENCES document_template(id) ON DELETE CASCADE,
  version       integer NOT NULL CHECK (version >= 1),
  -- Template source: HTML with {{…}} tags (lib/documents/template.ts), ≤ 200 KB.
  body          text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 204800),
  css           text NOT NULL DEFAULT '' CHECK (octet_length(css) <= 65536),
  page          jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(page) = 'object'),
  -- sha256 of (body, css, page): what a rendered document was made from.
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  created_by    uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (template_id, version)
);

CREATE TABLE rendered_document (
  id               uuid PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  record_id        uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  template_id      uuid NOT NULL,
  template_version integer NOT NULL,
  -- sha256 of the canonical JSON snapshot the document was rendered from.
  snapshot_sha256  text NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  -- {records: [{id, computed: [field keys]}]}: what a reader must be able to read.
  snapshot_refs    jsonb NOT NULL CHECK (jsonb_typeof(snapshot_refs) = 'object'),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  storage_key      text NOT NULL UNIQUE,
  size_bytes       bigint NOT NULL CHECK (size_bytes > 0),
  pdf_sha256       text NOT NULL CHECK (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  page_count       integer NOT NULL CHECK (page_count BETWEEN 1 AND 50),
  -- The triggering principal: a person, or an automation's execution principal.
  rendered_by      uuid NOT NULL REFERENCES principal(id),
  -- Set when an automation rendered it: `run:node:iteration` (§8.8), so a
  -- retried effect finds its document instead of making a second one.
  effect_id        text UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (template_id, template_version) REFERENCES document_template_version(template_id, version)
);
CREATE INDEX rendered_document_record_idx ON rendered_document (record_id, created_at, id);

-- Immutable: a template version and a rendered document never change once written.
CREATE FUNCTION sechura_immutable_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER document_template_version_immutable BEFORE UPDATE ON document_template_version
  FOR EACH ROW EXECUTE FUNCTION sechura_immutable_row();
CREATE TRIGGER rendered_document_immutable BEFORE UPDATE ON rendered_document
  FOR EACH ROW EXECUTE FUNCTION sechura_immutable_row();
