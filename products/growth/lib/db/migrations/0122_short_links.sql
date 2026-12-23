-- Pages (lib/pages/links.ts): short links, `/go/<code>` on Growth's address and every address of the company's own.
--
-- A link sends people to the one place stored for its code (a page of this Growth, at its live address when the link
-- is opened, or an https address) and never anywhere a request names. Its campaign tags are added to that place when it
-- is opened, never over a parameter the address already has. While the hold is on a tool's link waits for a person
-- (`waiting`, with the ask); a live link's destination never changes (turn it off first). Clicks are a count per link
-- per UTC day, and nothing about who clicked.

CREATE TABLE short_links (
  id text PRIMARY KEY,
  code text NOT NULL CONSTRAINT short_links_code_key UNIQUE
    CONSTRAINT short_links_code_check CHECK (code ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  name text NOT NULL CONSTRAINT short_links_name_check CHECK (char_length(name) BETWEEN 1 AND 120),
  destination text CONSTRAINT short_links_destination_check CHECK (destination IS NULL OR (char_length(destination) <= 2000 AND destination ~ '^https://')),
  page_id text REFERENCES pages(id) ON DELETE RESTRICT,
  utm_source text CONSTRAINT short_links_utm_source_check CHECK (char_length(utm_source) <= 60),
  utm_medium text CONSTRAINT short_links_utm_medium_check CHECK (char_length(utm_medium) <= 60),
  utm_campaign text CONSTRAINT short_links_utm_campaign_check CHECK (char_length(utm_campaign) <= 60),
  state text NOT NULL DEFAULT 'off' CONSTRAINT short_links_state_check CHECK (state IN ('live', 'waiting', 'off')),
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT short_links_ask_note_check CHECK (char_length(ask_note) <= 500),
  sent_back_note text CONSTRAINT short_links_sent_back_note_check CHECK (char_length(sent_back_note) <= 300),
  turned_on_at timestamptz,
  turned_on_by text REFERENCES users(id) ON DELETE SET NULL,
  turned_off_at timestamptz,
  turned_off_by text REFERENCES users(id) ON DELETE SET NULL,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT short_links_one_destination CHECK ((destination IS NULL) <> (page_id IS NULL)),
  CONSTRAINT short_links_waiting_has_ask CHECK (state <> 'waiting' OR asked_at IS NOT NULL)
);
CREATE INDEX short_links_list_idx ON short_links (created_at DESC, id DESC);
CREATE INDEX short_links_waiting_idx ON short_links (asked_at) WHERE state = 'waiting';
CREATE INDEX short_links_page_idx ON short_links (page_id) WHERE page_id IS NOT NULL;

CREATE TABLE short_link_clicks (
  link_id text NOT NULL REFERENCES short_links(id) ON DELETE CASCADE,
  day date NOT NULL,
  clicks integer NOT NULL DEFAULT 0 CONSTRAINT short_link_clicks_clicks_check CHECK (clicks >= 0),
  PRIMARY KEY (link_id, day)
);
