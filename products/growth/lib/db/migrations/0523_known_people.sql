-- Round B's surveys and site capture (B4, DESIGN 7 and 16 C; lib/feedback/known.ts): knowing who answers, two ways and
-- only two. A handle a click on Growth's own email adds to the address (`gk`), naming the click's contact: a random
-- key, never a token over an id, good for a day on the company's site. And a remembered browser joined to a contact
-- (revenue's `site_visitors`): every such browser counts (the lead's ruling on D2), unless the company turns on
-- `known_needs_yes`, when the remember question says so in one more sentence and only a yes to those words counts
-- (`yes_covers_forms`, written by the collector at the yes).

CREATE TABLE known_handles (
  handle text PRIMARY KEY CONSTRAINT known_handles_handle_check CHECK (handle ~ '^[A-Za-z0-9]{22}$'),
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  link_id text,
  campaign_id text REFERENCES campaigns(id) ON DELETE SET NULL,
  journey_id text,
  made_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX known_handles_made_idx ON known_handles (made_at);
CREATE INDEX known_handles_contact_idx ON known_handles (contact_id);

ALTER TABLE site_visitors ADD COLUMN yes_covers_forms boolean NOT NULL DEFAULT false;

ALTER TABLE revenue_settings
  ADD COLUMN known_needs_yes boolean NOT NULL DEFAULT false,
  ADD COLUMN known_line text CONSTRAINT revenue_settings_known_line_check CHECK (char_length(known_line) <= 240);
