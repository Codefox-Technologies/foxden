-- Pages (lib/pages/): landing pages a company builds from blocks and publishes on Growth's own address (/l/<slug>) or
-- on an address of its own (a page domain, go.example.com), with every published or asked-for state kept as a version.
--
-- A page's draft is one document (the page editor's, lib/pages/document.ts), changed in place; publishing, or a tool's
-- ask to publish, freezes the draft into a numbered version, and the live page is always exactly one of its own
-- versions. A version's document never changes once made (a trigger below holds it), so what a person approved is
-- what goes, and an old version brought back only becomes the draft again. Pages are archived, never deleted; versions
-- are kept for as long as their page; a domain is removed by `removed_at`, never deleted.

CREATE TABLE page_domains (
  id text PRIMARY KEY,
  -- A subdomain of the company's own (never an apex: it needs a CNAME), lower case, no trailing dot.
  host text NOT NULL CONSTRAINT page_domains_host_check CHECK (
    char_length(host) <= 253 AND host ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z][a-z0-9-]{1,62}$'),
  -- pending: added, not pointing here yet; ready: it points here; failing: it did, and does not any more.
  state text NOT NULL DEFAULT 'pending' CONSTRAINT page_domains_state_check CHECK (state IN ('pending', 'ready', 'failing')),
  check_detail text NOT NULL DEFAULT '' CONSTRAINT page_domains_check_detail_check CHECK (char_length(check_detail) <= 300),
  checked_at timestamptz,
  -- The last time a page was served on it (written at most once an hour): proof it is reached over https.
  last_served_at timestamptz,
  added_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  removed_by text REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX page_domains_host_key ON page_domains (host) WHERE removed_at IS NULL;

CREATE TABLE pages (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT pages_name_check CHECK (char_length(name) BETWEEN 1 AND 120),
  -- The page's part of its address: /l/<slug> on Growth's own address, /<slug> on its domain.
  slug text NOT NULL CONSTRAINT pages_slug_check CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$'),
  domain_id text REFERENCES page_domains(id),
  -- The page a visitor gets at its domain's own root.
  is_home boolean NOT NULL DEFAULT false,
  draft jsonb NOT NULL,
  draft_updated_at timestamptz NOT NULL DEFAULT now(),
  draft_updated_by text REFERENCES users(id) ON DELETE SET NULL,
  -- The version a visitor gets; null while the page is not live.
  live_version_id text,
  published_at timestamptz,
  published_by text REFERENCES users(id) ON DELETE SET NULL,
  unpublished_at timestamptz,
  unpublished_by text REFERENCES users(id) ON DELETE SET NULL,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  archived_by text REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT pages_home_needs_domain CHECK (NOT is_home OR domain_id IS NOT NULL),
  CONSTRAINT pages_archived_not_live CHECK (archived_at IS NULL OR live_version_id IS NULL)
);
-- One page per address among pages that are not archived (an archived page's slug is free again).
CREATE UNIQUE INDEX pages_address_key ON pages (coalesce(domain_id, ''), slug) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX pages_home_key ON pages (domain_id) WHERE is_home AND archived_at IS NULL;
CREATE INDEX pages_list_idx ON pages (updated_at DESC, id DESC);
CREATE INDEX pages_domain_idx ON pages (domain_id) WHERE domain_id IS NOT NULL;

CREATE TABLE page_versions (
  id text PRIMARY KEY,
  page_id text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  -- 1, 2, 3 within its page.
  number integer NOT NULL CONSTRAINT page_versions_number_check CHECK (number > 0),
  document jsonb NOT NULL,
  -- The forms its sign-up blocks show, so the forms route can tell a page that shows a form from one that does not.
  form_ids text[] NOT NULL DEFAULT '{}',
  made_by text REFERENCES users(id) ON DELETE SET NULL,
  made_at timestamptz NOT NULL DEFAULT now(),
  -- The first time it went live.
  published_at timestamptz,
  -- A tool's ask to publish it, while the hold is on, and a person's answer.
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT page_versions_ask_note_check CHECK (char_length(ask_note) <= 500),
  answer text CONSTRAINT page_versions_answer_check CHECK (answer IN ('published', 'sent_back', 'closed')),
  answered_by text REFERENCES users(id) ON DELETE SET NULL,
  answered_at timestamptz,
  answer_note text CONSTRAINT page_versions_answer_note_check CHECK (char_length(answer_note) <= 300),
  CONSTRAINT page_versions_number_key UNIQUE (page_id, number),
  CONSTRAINT page_versions_id_page_key UNIQUE (id, page_id),
  CONSTRAINT page_versions_answer_needs_ask CHECK (answer IS NULL OR asked_at IS NOT NULL)
);
-- A page has at most one open ask.
CREATE UNIQUE INDEX page_versions_open_ask_key ON page_versions (page_id) WHERE asked_at IS NOT NULL AND answered_at IS NULL;
CREATE INDEX page_versions_waiting_idx ON page_versions (asked_at) WHERE asked_at IS NOT NULL AND answered_at IS NULL;

-- The live version is one of the page's own.
ALTER TABLE pages ADD CONSTRAINT pages_live_version_fk FOREIGN KEY (live_version_id, id)
  REFERENCES page_versions (id, page_id) ON DELETE SET NULL (live_version_id);

-- What a version is never changes: its page, its number and its document stay as they were made. Only its ask, its
-- answer and when it first went live are written after.
CREATE FUNCTION page_versions_keep_what_was_made() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.page_id IS DISTINCT FROM OLD.page_id OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.document IS DISTINCT FROM OLD.document OR NEW.form_ids IS DISTINCT FROM OLD.form_ids THEN
    RAISE EXCEPTION 'a page version is kept as it was made';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER page_versions_keep_what_was_made BEFORE UPDATE ON page_versions
  FOR EACH ROW EXECUTE FUNCTION page_versions_keep_what_was_made();
