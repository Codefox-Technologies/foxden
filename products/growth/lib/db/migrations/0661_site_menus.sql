-- Pages depth (round C, C2): a menu for a site of several pages (lib/pages/menus.ts).
--
-- One menu an address: each address of the company's own that serves pages, and one for the pages on Growth's own
-- address (domain_id null). A flat, ordered list of at most 12 items, each a page of that address or an outside https
-- link, with a label. The draft list changes in place; publishing copies it to the live list a visitor's menu block
-- draws. A tool's publish while the hold is on asks: the list it asked for is kept as it was asked (asked_items) and a
-- person publishes exactly it, or sends it back. Publishing an empty list takes the menu off: stopping, never held.

CREATE TABLE site_menus (
  id text PRIMARY KEY,
  domain_id text REFERENCES page_domains(id),
  items jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT site_menus_items_check CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) <= 12),
  live_items jsonb NOT NULL DEFAULT '[]'
    CONSTRAINT site_menus_live_items_check CHECK (jsonb_typeof(live_items) = 'array' AND jsonb_array_length(live_items) <= 12),
  published_at timestamptz,
  published_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_items jsonb
    CONSTRAINT site_menus_asked_items_check CHECK (asked_items IS NULL OR (jsonb_typeof(asked_items) = 'array' AND jsonb_array_length(asked_items) <= 12)),
  asked_at timestamptz,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  ask_note text CONSTRAINT site_menus_ask_note_check CHECK (char_length(ask_note) <= 500),
  answer text CONSTRAINT site_menus_answer_check CHECK (answer IN ('published', 'sent_back', 'closed')),
  answered_at timestamptz,
  answered_by text REFERENCES users(id) ON DELETE SET NULL,
  answer_note text CONSTRAINT site_menus_answer_note_check CHECK (char_length(answer_note) <= 300),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT site_menus_ask_check CHECK ((asked_at IS NULL) = (asked_items IS NULL))
);
-- One menu an address, Growth's own (no domain) included.
CREATE UNIQUE INDEX site_menus_address_key ON site_menus ((coalesce(domain_id, '')));
CREATE INDEX site_menus_waiting_idx ON site_menus (asked_at) WHERE asked_at IS NOT NULL AND answered_at IS NULL;
