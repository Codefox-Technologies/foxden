-- Pages (lib/pages/): which sign-ups came from which page, and how often each page was opened.
--
-- A sign-up made through a page's form block is noted here by the pages area's sign-up hook (lib/pages/signup-hooks.ts),
-- in the sign-up's own transaction, and goes with the sign-up (the contact's erase removes both). A page's sign-up
-- figures are read from these rows and the sign-ups they name, never from its visits.
--
-- A visit is a count per page, per UTC day, per source (where the visitor came from: a campaign tag, another site, or
-- direct), and nothing else: no address, no browser string, no identifier of any visitor is kept, anywhere.

CREATE TABLE page_signups (
  signup_id text PRIMARY KEY REFERENCES form_signups(id) ON DELETE CASCADE,
  page_id text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX page_signups_page_idx ON page_signups (page_id, created_at);

CREATE TABLE page_visits (
  page_id text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  day date NOT NULL,
  source text NOT NULL CONSTRAINT page_visits_source_check CHECK (source ~ '^[a-z0-9][a-z0-9._-]{0,59}$'),
  views integer NOT NULL DEFAULT 0 CONSTRAINT page_visits_views_check CHECK (views >= 0),
  PRIMARY KEY (page_id, day, source)
);
