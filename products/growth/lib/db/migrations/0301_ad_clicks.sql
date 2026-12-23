-- Click ids (lib/paid/clicks.ts): the token an ad platform adds to the address a person lands on after clicking an ad,
-- kept only for a person who said yes to ads, so a conversion can be told to the platform that sent them. Read from
-- the address of a Growth page or hosted form and posted with the sign-up as a hidden field; nothing is kept on the
-- visitor's device, and nothing at all for anyone who did not say yes. Meta's is kept as Meta asks for it,
-- `fb.1.<ms>.<fbclid>`. Kept 90 days, the longest any platform takes a click (the area's housekeeping); an erase
-- deletes them with the contact.

CREATE TABLE ad_clicks (
  id text PRIMARY KEY,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind text NOT NULL CONSTRAINT ad_clicks_kind_check CHECK (kind IN ('gclid', 'gbraid', 'wbraid', 'fbc', 'li_fat_id', 'msclkid')),
  value text NOT NULL CONSTRAINT ad_clicks_value_check CHECK (length(value) <= 600),
  -- When the page with it was answered (or Fennec's capture time).
  seen_at timestamptz NOT NULL,
  -- Where the sign-up came from: a Growth page, the hosted form, its embed, a company's own form posting to it, Fennec, Pampas.
  source text NOT NULL CONSTRAINT ad_clicks_source_check CHECK (source IN ('page', 'hosted', 'embed', 'site', 'fennec', 'pampas')),
  -- The sign-up's id, or Fennec's lead id.
  source_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ad_clicks_contact_kind_value_key UNIQUE (contact_id, kind, value)
);
CREATE INDEX ad_clicks_contact_idx ON ad_clicks (contact_id, seen_at DESC);
CREATE INDEX ad_clicks_sweep_idx ON ad_clicks (seen_at);

-- What a sign-up said about ads, waiting for the sign-up's confirmation: a tick (a yes, with the words shown), or a
-- privacy signal with no tick (a no), and the click ids its page carried. Like a topic's consent, none of it counts
-- until the address's owner confirms (on a form without confirmation, at once): whoever else types an address can say
-- nothing about ads for its owner. Applied and deleted on confirmation; swept a day after the confirmation link ends.
CREATE TABLE ad_signup_waits (
  signup_id text PRIMARY KEY REFERENCES form_signups(id) ON DELETE CASCADE,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  -- yes: the tick; no: a privacy signal and no tick; null: only click ids.
  answer text CONSTRAINT ad_signup_waits_answer_check CHECK (answer IN ('yes', 'no')),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  named text[] NOT NULL DEFAULT '{}',
  -- [{ "kind": "gclid", "value": "...", "seen_at": "..." }], shape-checked when read from the form.
  clicks jsonb NOT NULL DEFAULT '[]'::jsonb,
  click_source text NOT NULL CONSTRAINT ad_signup_waits_click_source_check CHECK (click_source IN ('page', 'hosted', 'embed', 'site', 'pampas')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ad_signup_waits_created_idx ON ad_signup_waits (created_at);
