-- Revenue (lib/revenue/visits.ts): remembered browsers and their visits, for a site in count and remember, only after
-- the visitor said yes. A visitor is the random number its browser keeps (`_gv`); it records when it said yes, in which
-- region and to which version of the words. A visit is one sitting on a site (it ends after 30 minutes with nothing):
-- where it landed, where it came from, its pages. Joined to a person (a sign-up, an email link: step 5), a visitor names
-- its contact, and erasing the contact takes everything here with it (every contact reference cascades). A person's
-- objection (`visit_objections`) deletes their joined browsers and refuses any later join. Join handles are the
-- one-use, ten-minute keys an email link carries (`gr`), swept after a day.

CREATE TABLE site_visitors (
  id text PRIMARY KEY CONSTRAINT site_visitors_id_check CHECK (id ~ '^[A-Za-z0-9]{22}$'),
  cookie_domain text CONSTRAINT site_visitors_cookie_domain_check CHECK (char_length(cookie_domain) <= 253),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  said_yes_at timestamptz NOT NULL DEFAULT now(),
  yes_region text NOT NULL CONSTRAINT site_visitors_yes_region_check CHECK (yes_region IN ('eu', 'uk', 'elsewhere', 'unknown')),
  yes_words text NOT NULL CONSTRAINT site_visitors_yes_words_check CHECK (char_length(yes_words) BETWEEN 1 AND 40),
  contact_id text REFERENCES contacts(id) ON DELETE CASCADE,
  joined_at timestamptz,
  joined_how text CONSTRAINT site_visitors_joined_how_check CHECK (joined_how IN ('signup', 'email')),
  claims_refused integer NOT NULL DEFAULT 0 CONSTRAINT site_visitors_claims_refused_check CHECK (claims_refused >= 0),
  CONSTRAINT site_visitors_joined CHECK ((contact_id IS NULL) = (joined_at IS NULL) AND (contact_id IS NULL) = (joined_how IS NULL))
);
CREATE INDEX site_visitors_contact_idx ON site_visitors (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX site_visitors_last_seen_idx ON site_visitors (last_seen_at) WHERE contact_id IS NULL;

CREATE TABLE site_visits (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  visitor_id text NOT NULL REFERENCES site_visitors(id) ON DELETE CASCADE,
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL,
  last_at timestamptz NOT NULL,
  closed_at timestamptz,
  landing_host text NOT NULL CONSTRAINT site_visits_landing_host_check CHECK (char_length(landing_host) <= 253),
  landing_path text NOT NULL CONSTRAINT site_visits_landing_path_check CHECK (char_length(landing_path) BETWEEN 1 AND 300),
  referrer_host text NOT NULL DEFAULT '' CONSTRAINT site_visits_referrer_host_check CHECK (char_length(referrer_host) <= 253),
  source text NOT NULL DEFAULT '' CONSTRAINT site_visits_source_check CHECK (char_length(source) <= 60),
  medium text NOT NULL DEFAULT '' CONSTRAINT site_visits_medium_check CHECK (char_length(medium) <= 60),
  campaign text NOT NULL DEFAULT '' CONSTRAINT site_visits_campaign_check CHECK (char_length(campaign) <= 60),
  content text NOT NULL DEFAULT '' CONSTRAINT site_visits_content_check CHECK (char_length(content) <= 60),
  term text NOT NULL DEFAULT '' CONSTRAINT site_visits_term_check CHECK (char_length(term) <= 60),
  click_kind text NOT NULL DEFAULT '' CONSTRAINT site_visits_click_kind_check CHECK (click_kind IN ('', 'gclid', 'gbraid', 'wbraid', 'dclid', 'msclkid', 'li_fat_id', 'ttclid', 'fbclid')),
  click_id text CONSTRAINT site_visits_click_id_check CHECK (char_length(click_id) <= 200),
  pages integer NOT NULL DEFAULT 1 CONSTRAINT site_visits_pages_check CHECK (pages >= 1),
  paths text[] NOT NULL DEFAULT '{}' CONSTRAINT site_visits_paths_check CHECK (cardinality(paths) <= 30),
  page_ids text[] NOT NULL DEFAULT '{}' CONSTRAINT site_visits_page_ids_check CHECK (cardinality(page_ids) <= 30),
  from_click text,
  contact_id text REFERENCES contacts(id) ON DELETE CASCADE
);
CREATE INDEX site_visits_visitor_idx ON site_visits (visitor_id, last_at);
CREATE INDEX site_visits_contact_idx ON site_visits (contact_id, started_at) WHERE contact_id IS NOT NULL;
CREATE INDEX site_visits_started_idx ON site_visits (started_at);
CREATE INDEX site_visits_open_idx ON site_visits (last_at) WHERE closed_at IS NULL;

CREATE TABLE email_join_handles (
  handle text PRIMARY KEY CONSTRAINT email_join_handles_handle_check CHECK (handle ~ '^[A-Za-z0-9]{16}$'),
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  link_id text,
  campaign_id text,
  made_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);
CREATE INDEX email_join_handles_made_idx ON email_join_handles (made_at);

CREATE TABLE visit_objections (
  contact_id text PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  how text NOT NULL CONSTRAINT visit_objections_how_check CHECK (how IN ('person', 'manager')),
  by text REFERENCES users(id) ON DELETE SET NULL
);
