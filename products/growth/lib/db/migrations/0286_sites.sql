-- The company's own websites (the blog area, lib/sites/): each site is one website as Growth knows it, its origins,
-- the public key its one script names, the privacy notice a visitor reads when giving an address, the sign-up forms and
-- guides it may show, and its pop-up (its words and rules come with the pop-up). Its script asks for the site's
-- configuration as data and answers only to the site's own origins. A site a tool adds while the hold is on is made
-- switched off (it answers nothing) until a person turns it on; a tool's change to a live site's public parts waits in
-- site_changes. Sites are archived, never deleted.

CREATE TABLE sites (
  id text PRIMARY KEY,
  public_key text NOT NULL CONSTRAINT sites_public_key_key UNIQUE CONSTRAINT sites_public_key_check CHECK (public_key ~ '^[a-z0-9]{6,20}$'),
  name text NOT NULL CONSTRAINT sites_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  -- https://host, with nothing after it, at most 5.
  origins text[] NOT NULL CONSTRAINT sites_origins_check CHECK (cardinality(origins) BETWEEN 1 AND 5),
  privacy_url text NOT NULL DEFAULT '' CONSTRAINT sites_privacy_url_check CHECK (privacy_url = '' OR privacy_url ~ '^https://'),
  form_ids text[] NOT NULL DEFAULT '{}',
  guide_ids text[] NOT NULL DEFAULT '{}',
  -- The pop-up's words and rules, without its on or off (the pop-up's own step reads and checks them).
  popup jsonb NOT NULL DEFAULT '{}',
  popup_on boolean NOT NULL DEFAULT false,
  -- When the configuration last answered each origin: { "<origin>": "<iso>" }, written at most once an hour each.
  last_seen jsonb NOT NULL DEFAULT '{}',
  switched_off_at timestamptz,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT sites_ask_note_check CHECK (char_length(ask_note) <= 500),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  archived_by text REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT sites_pieces_check CHECK (cardinality(form_ids) + cardinality(guide_ids) <= 20)
);
CREATE INDEX sites_list_idx ON sites (updated_at DESC, id DESC);
CREATE INDEX sites_waiting_idx ON sites (asked_at) WHERE asked_at IS NOT NULL;

-- A tool's change to what a live site shows or where it answers, waiting for a person: guide_changes' shape.
CREATE TABLE site_changes (
  id text PRIMARY KEY,
  site_id text NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  change jsonb NOT NULL,
  fields text[] NOT NULL,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  ask_note text CONSTRAINT site_changes_ask_note_check CHECK (char_length(ask_note) <= 500),
  answer text CONSTRAINT site_changes_answer_check CHECK (answer IN ('released', 'sent_back', 'closed')),
  answered_by text REFERENCES users(id) ON DELETE SET NULL,
  answered_at timestamptz,
  answer_note text CONSTRAINT site_changes_answer_note_check CHECK (char_length(answer_note) <= 300)
);
CREATE UNIQUE INDEX site_changes_open_key ON site_changes (site_id) WHERE answered_at IS NULL;
CREATE INDEX site_changes_waiting_idx ON site_changes (asked_at) WHERE answered_at IS NULL;

-- What a site's script showed, per UTC day: the pop-up shown or closed, an inline piece drawn, and a sign-up taken
-- through the site (counted by the server, never sent by the script). Nothing about a visitor: no address, no page, no
-- identifier. A form or guide's key, or ''.
CREATE TABLE site_counts (
  site_id text NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  event text NOT NULL CONSTRAINT site_counts_event_check CHECK (event IN ('shown', 'closed', 'inline', 'signup')),
  piece text NOT NULL DEFAULT '',
  count integer NOT NULL DEFAULT 0 CONSTRAINT site_counts_count_check CHECK (count >= 0),
  PRIMARY KEY (site_id, day, event, piece)
);
