-- Revenue (lib/revenue/touches.ts): a touch is one moment a known person met the company's marketing that can be
-- credited: a remembered visit once its browser is joined to them, a click in a campaign or journey email (never one a
-- mail scanner likely made), a sign-up on a Growth form, a sign-up through a referrer's link. Every writer is idempotent
-- (`origin` is unique: `visit:<id>`, `click:<email event id>`, `signup:<sign-up id>`), and one moment of the same
-- source, campaign and thing on one UTC day for one person is one touch (`same_day`). Other areas add kinds through
-- `recordTouch` and this check list, never renamed. Campaign names are one list, so the tags stay consistent.

CREATE TABLE touches (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  at timestamptz NOT NULL,
  day date NOT NULL,
  kind text NOT NULL CONSTRAINT touches_kind_check CHECK (kind IN ('visit', 'email_click', 'signup', 'referral')),
  source text NOT NULL DEFAULT '' CONSTRAINT touches_source_check CHECK (char_length(source) <= 60),
  medium text NOT NULL DEFAULT '' CONSTRAINT touches_medium_check CHECK (char_length(medium) <= 60),
  campaign text NOT NULL DEFAULT '' CONSTRAINT touches_campaign_check CHECK (char_length(campaign) <= 60),
  content text NOT NULL DEFAULT '' CONSTRAINT touches_content_check CHECK (char_length(content) <= 60),
  term text NOT NULL DEFAULT '' CONSTRAINT touches_term_check CHECK (char_length(term) <= 60),
  referrer_host text NOT NULL DEFAULT '' CONSTRAINT touches_referrer_host_check CHECK (char_length(referrer_host) <= 253),
  click_kind text NOT NULL DEFAULT '' CONSTRAINT touches_click_kind_check CHECK (click_kind IN ('', 'gclid', 'gbraid', 'wbraid', 'dclid', 'msclkid', 'li_fat_id', 'ttclid', 'fbclid')),
  object_kind text CONSTRAINT touches_object_kind_check CHECK (object_kind IN ('campaign', 'journey', 'post', 'page', 'form', 'short_link', 'referral_program')),
  object_id text CONSTRAINT touches_object_id_check CHECK (char_length(object_id) <= 40),
  visit_id bigint REFERENCES site_visits(id) ON DELETE SET NULL,
  detail jsonb NOT NULL DEFAULT '{}' CONSTRAINT touches_detail_check CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 1024),
  origin text NOT NULL CONSTRAINT touches_origin_key UNIQUE CONSTRAINT touches_origin_check CHECK (char_length(origin) <= 80),
  same_day text NOT NULL CONSTRAINT touches_same_day_check CHECK (char_length(same_day) = 32),
  CONSTRAINT touches_object_pair CHECK ((object_kind IS NULL) = (object_id IS NULL))
);
CREATE INDEX touches_contact_idx ON touches (contact_id, at);
CREATE UNIQUE INDEX touches_same_day_key ON touches (contact_id, day, same_day);
CREATE INDEX touches_at_idx ON touches (at);

CREATE TABLE campaign_names (
  id text PRIMARY KEY,
  slug text NOT NULL CONSTRAINT campaign_names_slug_check CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$'),
  label text NOT NULL CONSTRAINT campaign_names_label_check CHECK (char_length(label) BETWEEN 1 AND 80),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE UNIQUE INDEX campaign_names_live_slug_key ON campaign_names (slug) WHERE archived_at IS NULL;

-- Where the touch writers have got to: the last email event read for click touches.
CREATE TABLE touch_cursors (
  name text PRIMARY KEY CONSTRAINT touch_cursors_name_check CHECK (name IN ('email_clicks')),
  last_id bigint NOT NULL DEFAULT 0
);
