-- Library, 0039: phase 4's groundwork, the graph, Ask and the suite (products/library/docs/phase4-groundwork.md).
-- Self-contained: it references organisations and spaces, and nothing another phase 4 stream adds. 0037 stays
-- unused for good (the runner applies files in name order, so a late 0037 would run in a different place on an
-- existing database than on a new one).
--
-- 1. Suite targets in the links table. A link to a record in another product is written by id
--    (`[[fennec:deal/dl_…|Apex Rigging]]`, `@codefox/shared/contracts/suite-graph`'s link form), and lib/links/write.ts
--    keeps which record it names in three columns, so the graph, `related` and a record's backlinks find it by
--    index. A name typed by hand (`[[fennec:Apex Rigging]]`) names no record: its columns stay empty. Existing
--    links are backfilled below by the same rule `parseSuiteTarget` reads (lib/links/suite-targets.int.test.ts
--    holds the two to each other).
-- 2. Settings people change, each with its default (the founder's rulings of 2 Nov 2026):
--    - `ask_settings`: Ask on or off for the organisation, an admin's switch. No row is the default, on.
--    - `suite_settings`: one switch per product (Fennec, Arctic, Corsac) for the organisation's links into it, an
--      admin's. No row is the default, off: an upgrade never switches a product's links on.
--    - `spaces.ask_reads`: whether Ask may read the space, its managers' switch, on by default. A setting that
--      decides what AI may do is set on screen only, never by an AI (phase 3's question 4).
--    Each change is audited by lib/suite/settings.ts.
-- 3. Reserved slugs. `fennec`, `arctic`, `corsac`, `pampas`, `culpeo`, `cape`, `sechura` and `pulse` are the
--    suite's link prefixes, now and to come, so no new space takes one: a space named that way is given a tail, as
--    every new space is (lib/spaces/slug.ts), and the trigger below refuses one written by hand. A space that
--    already holds one keeps it, counted here and left alone: a record's `<type>/<id>` form is never a page's
--    title, so its links still read as they did.

-- ── 1. Suite targets ────────────────────────────────────────────────────────────────────────────

ALTER TABLE links
  ADD COLUMN target_app text,
  ADD COLUMN target_record_type text,
  ADD COLUMN target_record_id text,
  ADD CONSTRAINT links_suite_target CHECK (
    (target_app IS NULL AND target_record_type IS NULL AND target_record_id IS NULL)
    OR (target_app IN ('fennec', 'recall', 'corsac') AND target_record_type ~ '^[a-z]+$' AND target_record_id ~ '^[A-Za-z0-9_]{1,80}$')
  );

CREATE INDEX links_suite_target_idx ON links (organisation_id, target_app, target_record_id) WHERE target_app IS NOT NULL;

-- The backfill: every link whose target is a record by `parseSuiteTarget`'s rule (a prefix, a type a page may link
-- to, and an id of that type's shape; nothing after it).
WITH shapes (prefix, app, record_type, id_shape) AS (
  VALUES
    ('fennec', 'fennec', 'company', '^cmp_[0-9A-Za-z]{1,64}$'),
    ('fennec', 'fennec', 'contact', '^cnt_[0-9A-Za-z]{1,64}$'),
    ('fennec', 'fennec', 'deal', '^dl_[0-9A-Za-z]{1,64}$'),
    ('arctic', 'recall', 'meeting', '^m_[0-9a-z]{12}$'),
    ('corsac', 'corsac', 'document', '^doc_[0-9A-Za-z]{1,64}$')
), parsed AS (
  SELECT from_page_id, ordinal, m[1] AS prefix, m[2] AS record_type, m[3] AS record_id
    FROM (SELECT from_page_id, ordinal, regexp_match(btrim(target, E' \t\n\r'), '^([a-z]+):([a-z]+)/([^][[:space:]/#|]+)$') AS m
            FROM links WHERE target_app IS NULL) t
   WHERE m IS NOT NULL
)
UPDATE links l
   SET target_app = s.app, target_record_type = p.record_type, target_record_id = p.record_id, target_space_id = NULL, to_page_id = NULL
  FROM parsed p JOIN shapes s ON s.prefix = p.prefix AND s.record_type = p.record_type AND p.record_id ~ s.id_shape
 WHERE l.from_page_id = p.from_page_id AND l.ordinal = p.ordinal;

-- ── 2. Settings ─────────────────────────────────────────────────────────────────────────────────

CREATE TABLE ask_settings (
  organisation_id     text PRIMARY KEY REFERENCES organisations (id) ON DELETE CASCADE,
  ask_on              boolean NOT NULL,
  updated_by          text,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE suite_settings (
  organisation_id     text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  app                 text NOT NULL CHECK (app IN ('fennec', 'recall', 'corsac')),
  links_on            boolean NOT NULL,
  updated_by          text,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, app)
);

ALTER TABLE spaces ADD COLUMN ask_reads boolean NOT NULL DEFAULT true;

-- ── 3. Reserved slugs ───────────────────────────────────────────────────────────────────────────

CREATE FUNCTION library_reserved_slug(slug text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT slug IN ('fennec', 'arctic', 'corsac', 'pampas', 'culpeo', 'cape', 'sechura', 'pulse') $$;

CREATE FUNCTION library_refuse_reserved_slug() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF library_reserved_slug(NEW.slug) AND (TG_OP = 'INSERT' OR OLD.slug IS DISTINCT FROM NEW.slug) THEN
    RAISE EXCEPTION 'the space slug % is reserved for links into another product', NEW.slug USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER spaces_reserved_slug BEFORE INSERT OR UPDATE OF slug ON spaces
  FOR EACH ROW EXECUTE FUNCTION library_refuse_reserved_slug();

DO $$
DECLARE clashes integer;
BEGIN
  SELECT count(*) INTO clashes FROM spaces WHERE library_reserved_slug(slug);
  IF clashes > 0 THEN
    RAISE NOTICE '0039: % space(s) already hold a reserved slug and keep it', clashes;
  END IF;
END $$;
