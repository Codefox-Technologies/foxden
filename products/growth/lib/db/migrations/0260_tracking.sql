-- Revenue (lib/revenue): the company's own websites Growth counts visits on, the rules for asking a visitor first, the
-- bare daily answers, and the channels results are told apart by.
--
-- A tracked site is one or more host names of the company's own website. Its mode is off, count (pages opened and where
-- visits came from, nothing kept on the visitor's device, nothing about any visitor) or remember (as count, and after
-- the visitor's yes a random number in a first-party cookie). A new site is off until a person makes it live: while the
-- hold is on a tool's raise (a mode up, an address added) waits for a person, in `asked_mode` and `asked_hosts` (the
-- addresses to add), and a lowering applies at once. No host is on two live sites (checked under a lock in code).
--
-- The rules for asking are one row: one rule per region of the visitor's time zone (ask first, or tell and let them say
-- no), the card's words (null is Growth's default), the privacy notice's address (needed before a site may remember),
-- the keeping periods and the email links' switches. A tool's raise of these waits in `asked_rules`.
--
-- Channels are configuration: an ordered list of rules, each an all-of list of conditions, read when results are read.
-- Email, Direct and Other are fixed (they cannot be removed); the rest are seeded with Growth's defaults.

CREATE TABLE tracked_sites (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT tracked_sites_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  hosts text[] NOT NULL CONSTRAINT tracked_sites_hosts_check CHECK (
    cardinality(hosts) BETWEEN 1 AND 10
    AND array_to_string(hosts, ' ') ~ '^(([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9])( ([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9])*$'
  ),
  cookie_domain text CONSTRAINT tracked_sites_cookie_domain_check CHECK (cookie_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$'),
  mode text NOT NULL DEFAULT 'off' CONSTRAINT tracked_sites_mode_check CHECK (mode IN ('off', 'count', 'remember')),
  asked_mode text CONSTRAINT tracked_sites_asked_mode_check CHECK (asked_mode IN ('count', 'remember')),
  asked_hosts text[] NOT NULL DEFAULT '{}' CONSTRAINT tracked_sites_asked_hosts_check CHECK (cardinality(asked_hosts) <= 10),
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT tracked_sites_ask_note_check CHECK (char_length(ask_note) <= 500),
  sent_back_note text CONSTRAINT tracked_sites_sent_back_note_check CHECK (char_length(sent_back_note) <= 300),
  last_heard_at timestamptz,
  last_heard_host text CONSTRAINT tracked_sites_last_heard_host_check CHECK (char_length(last_heard_host) <= 253),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  archived_by text REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT tracked_sites_ask_has_time CHECK ((asked_mode IS NULL AND cardinality(asked_hosts) = 0) = (asked_at IS NULL)),
  CONSTRAINT tracked_sites_archived_off CHECK (archived_at IS NULL OR (mode = 'off' AND asked_at IS NULL))
);
CREATE INDEX tracked_sites_list_idx ON tracked_sites (created_at, id);
CREATE INDEX tracked_sites_waiting_idx ON tracked_sites (asked_at) WHERE asked_at IS NOT NULL;
CREATE INDEX tracked_sites_hosts_idx ON tracked_sites USING gin (hosts) WHERE archived_at IS NULL;

CREATE TABLE revenue_settings (
  id text PRIMARY KEY DEFAULT 'default' CONSTRAINT revenue_settings_one_row CHECK (id = 'default'),
  rule_eu text NOT NULL DEFAULT 'ask' CONSTRAINT revenue_settings_rule_eu_check CHECK (rule_eu IN ('ask', 'tell')),
  rule_uk text NOT NULL DEFAULT 'tell' CONSTRAINT revenue_settings_rule_uk_check CHECK (rule_uk IN ('ask', 'tell')),
  rule_elsewhere text NOT NULL DEFAULT 'tell' CONSTRAINT revenue_settings_rule_elsewhere_check CHECK (rule_elsewhere IN ('ask', 'tell')),
  count_title text CONSTRAINT revenue_settings_count_title_check CHECK (char_length(count_title) BETWEEN 1 AND 80),
  count_body text CONSTRAINT revenue_settings_count_body_check CHECK (char_length(count_body) BETWEEN 1 AND 400),
  remember_title text CONSTRAINT revenue_settings_remember_title_check CHECK (char_length(remember_title) BETWEEN 1 AND 80),
  remember_body text CONSTRAINT revenue_settings_remember_body_check CHECK (char_length(remember_body) BETWEEN 1 AND 400),
  yes_count text CONSTRAINT revenue_settings_yes_count_check CHECK (char_length(yes_count) BETWEEN 1 AND 40),
  yes_remember text CONSTRAINT revenue_settings_yes_remember_check CHECK (char_length(yes_remember) BETWEEN 1 AND 40),
  no_label text CONSTRAINT revenue_settings_no_label_check CHECK (char_length(no_label) BETWEEN 1 AND 40),
  words_version text NOT NULL DEFAULT 'default-1' CONSTRAINT revenue_settings_words_version_check CHECK (char_length(words_version) BETWEEN 1 AND 40),
  privacy_url text CONSTRAINT revenue_settings_privacy_url_check CHECK (char_length(privacy_url) <= 2000 AND privacy_url ~ '^https://'),
  visits_keep_months integer NOT NULL DEFAULT 13 CONSTRAINT revenue_settings_visits_keep_months_check CHECK (visits_keep_months BETWEEN 1 AND 25),
  join_from_email boolean NOT NULL DEFAULT true,
  tag_email_links boolean NOT NULL DEFAULT true,
  keep_click_ids boolean NOT NULL DEFAULT false,
  lookback_days integer NOT NULL DEFAULT 365 CONSTRAINT revenue_settings_lookback_days_check CHECK (lookback_days BETWEEN 30 AND 730),
  default_model text NOT NULL DEFAULT 'linear' CONSTRAINT revenue_settings_default_model_check CHECK (default_model IN ('first', 'last', 'linear')),
  revenue_seen_by text NOT NULL DEFAULT 'managers' CONSTRAINT revenue_settings_revenue_seen_by_check CHECK (revenue_seen_by IN ('managers', 'everyone')),
  asked_rules jsonb CONSTRAINT revenue_settings_asked_rules_check CHECK (jsonb_typeof(asked_rules) = 'object'),
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT revenue_settings_ask_note_check CHECK (char_length(ask_note) <= 500),
  sent_back_note text CONSTRAINT revenue_settings_sent_back_note_check CHECK (char_length(sent_back_note) <= 300),
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT revenue_settings_ask_has_time CHECK ((asked_rules IS NULL) = (asked_at IS NULL))
);
INSERT INTO revenue_settings (id) VALUES ('default');

-- The bare daily yes and no counts of the card, per site and region: nothing else in a row.
CREATE TABLE site_answers_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  region text NOT NULL CONSTRAINT site_answers_days_region_check CHECK (region IN ('eu', 'uk', 'elsewhere', 'unknown')),
  yes integer NOT NULL DEFAULT 0 CONSTRAINT site_answers_days_yes_check CHECK (yes >= 0),
  no integer NOT NULL DEFAULT 0 CONSTRAINT site_answers_days_no_check CHECK (no >= 0),
  PRIMARY KEY (site_id, day, region)
);

CREATE TABLE channels (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT channels_name_check CHECK (char_length(name) BETWEEN 1 AND 40),
  position integer NOT NULL,
  fixed text CONSTRAINT channels_fixed_check CHECK (fixed IN ('email', 'direct', 'other')),
  archived_at timestamptz,
  CONSTRAINT channels_fixed_stays CHECK (fixed IS NULL OR archived_at IS NULL)
);
CREATE UNIQUE INDEX channels_name_live_key ON channels (lower(name)) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX channels_fixed_key ON channels (fixed) WHERE fixed IS NOT NULL;

-- One rule: when every condition holds (`{ field, op, values }`: field source, medium, campaign, referrer or click; op
-- is, contains, starts, ends, or any for a field with any value), the touch is the channel's. First match wins.
CREATE TABLE channel_rules (
  id text PRIMARY KEY,
  position integer NOT NULL,
  channel_id text NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  conditions jsonb NOT NULL CONSTRAINT channel_rules_conditions_check CHECK (jsonb_typeof(conditions) = 'array' AND jsonb_array_length(conditions) BETWEEN 1 AND 5)
);
CREATE INDEX channel_rules_position_idx ON channel_rules (position);

INSERT INTO channels (id, name, position, fixed) VALUES
  ('chn_email', 'Email', 1, 'email'),
  ('chn_social', 'Social', 2, NULL),
  ('chn_search', 'Search', 3, NULL),
  ('chn_paid_search', 'Paid search', 4, NULL),
  ('chn_paid_social', 'Paid social', 5, NULL),
  ('chn_referral', 'Referral', 6, NULL),
  ('chn_direct', 'Direct', 7, 'direct'),
  ('chn_other', 'Other', 8, 'other');

INSERT INTO channel_rules (id, position, channel_id, conditions) VALUES
  ('chr_paid_search_click', 1, 'chn_paid_search', '[{"field":"click","op":"is","values":["gclid","gbraid","wbraid","dclid","msclkid"]}]'),
  ('chr_paid_search_cpc', 2, 'chn_paid_search', '[{"field":"medium","op":"is","values":["cpc","ppc"]},{"field":"source","op":"contains","values":["google","bing","duckduckgo","yahoo","ecosia","brave","baidu","yandex"]}]'),
  ('chr_paid_search_paid', 3, 'chn_paid_search', '[{"field":"medium","op":"starts","values":["paid"]},{"field":"source","op":"contains","values":["google","bing","duckduckgo","yahoo","ecosia","brave","baidu","yandex"]}]'),
  ('chr_paid_social_click', 4, 'chn_paid_social', '[{"field":"click","op":"is","values":["li_fat_id","ttclid"]}]'),
  ('chr_paid_social_cpc', 5, 'chn_paid_social', '[{"field":"medium","op":"is","values":["cpc","ppc"]},{"field":"source","op":"contains","values":["linkedin","facebook","instagram","bsky","bluesky","youtube","reddit","tiktok","mastodon","threads"]}]'),
  ('chr_paid_social_paid', 6, 'chn_paid_social', '[{"field":"medium","op":"starts","values":["paid"]},{"field":"source","op":"contains","values":["linkedin","facebook","instagram","bsky","bluesky","youtube","reddit","tiktok","mastodon","threads"]}]'),
  ('chr_email_medium', 7, 'chn_email', '[{"field":"medium","op":"is","values":["email","newsletter"]}]'),
  ('chr_social_medium', 8, 'chn_social', '[{"field":"medium","op":"is","values":["social"]}]'),
  ('chr_social_source', 9, 'chn_social', '[{"field":"source","op":"contains","values":["linkedin","facebook","instagram","bsky","bluesky","youtube","reddit","mastodon","threads"]}]'),
  ('chr_social_source_short', 10, 'chn_social', '[{"field":"source","op":"is","values":["fb","ig","x","x.com","t.co","twitter","lnkd.in"]}]'),
  ('chr_social_click', 11, 'chn_social', '[{"field":"click","op":"is","values":["fbclid"]}]'),
  ('chr_social_referrer', 12, 'chn_social', '[{"field":"referrer","op":"ends","values":["linkedin.com","lnkd.in","facebook.com","fb.com","instagram.com","bsky.app","x.com","t.co","twitter.com","youtube.com","reddit.com","threads.net"]}]'),
  ('chr_search_medium', 13, 'chn_search', '[{"field":"medium","op":"is","values":["organic"]}]'),
  ('chr_search_referrer', 14, 'chn_search', '[{"field":"referrer","op":"contains","values":["google.","bing.","duckduckgo","yahoo.","ecosia","search.brave","baidu","yandex"]}]'),
  ('chr_referral_medium', 15, 'chn_referral', '[{"field":"medium","op":"is","values":["referral"]}]'),
  ('chr_referral_referrer', 16, 'chn_referral', '[{"field":"referrer","op":"any","values":[]}]');
