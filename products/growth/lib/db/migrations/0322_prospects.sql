-- Outreach (round B, B6, DESIGN 5.3, 6 Dec 2026), migration C: who the company wants to reach (fits), what Growth knows
-- about a person it may reach (a prospect: a contact someone looked at, a reason named or a sequence reached; a contact
-- with no row is new), why now (reasons, about a person or a company), and each person's agreements per channel
-- (append-only: the latest row per contact and channel is the state, and the runtime login may only add one).

CREATE TABLE prospect_fits (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT prospect_fits_name_check CHECK (char_length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CONSTRAINT prospect_fits_description_check CHECK (char_length(description) <= 500),
  -- { roles[], seniorities[], industries[], sizes: { min, max }, regions[], score: { at_least?, band? }, exclude: { customers, open_deals } }
  criteria jsonb NOT NULL,
  archived_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE prospects (
  id text PRIMARY KEY,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  fit_id text REFERENCES prospect_fits(id),
  state text NOT NULL DEFAULT 'new' CONSTRAINT prospects_state_check CHECK (state IN ('new', 'ready', 'in_sequence', 'reached', 'replied', 'not_a_fit', 'left_alone')),
  region text CONSTRAINT prospects_region_check CHECK (region ~ '^[A-Z]{2}$'),
  region_how text CONSTRAINT prospects_region_how_check CHECK (region_how IN ('fennec', 'company', 'phone', 'domain_guess', 'person')),
  address_kind text NOT NULL DEFAULT 'named' CONSTRAINT prospects_address_kind_check CHECK (address_kind IN ('named', 'role', 'personal')),
  -- Null: not known.
  sole_trader boolean,
  subscriber text NOT NULL DEFAULT 'unknown' CONSTRAINT prospects_subscriber_check CHECK (subscriber IN ('corporate', 'individual', 'unknown')),
  -- { kind: 'companies_house' | 'person', ref, at, by }
  subscriber_evidence jsonb,
  -- Where the address was published: http(s) only.
  published_url text CONSTRAINT prospects_published_url_check CHECK (published_url ~* '^https?://' AND char_length(published_url) <= 2000),
  -- { verdict: 'ok' | 'no_mx' | 'throwaway' | 'invalid' | 'fennec_invalid', at }
  address_check jsonb,
  source text NOT NULL CONSTRAINT prospects_source_check CHECK (source IN ('fennec', 'lusha', 'acquisition', 'listening', 'scoring', 'agent', 'person', 'import', 'journey')),
  decided_by text REFERENCES users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT prospects_contact_key UNIQUE (contact_id)
);
CREATE INDEX prospects_fit_idx ON prospects (fit_id, state);

CREATE TABLE prospect_reasons (
  id text PRIMARY KEY,
  prospect_id text REFERENCES prospects(id) ON DELETE CASCADE,
  -- A company's registrable domain: a signal about a company before a person there is found.
  company_key text CONSTRAINT prospect_reasons_company_key_check CHECK (company_key = lower(company_key) AND char_length(company_key) BETWEEN 3 AND 253),
  kind text NOT NULL CONSTRAINT prospect_reasons_kind_check CHECK (kind IN ('signal', 'job_ad', 'news', 'reply', 'event', 'person', 'agent', 'score', 'activity')),
  words text NOT NULL CONSTRAINT prospect_reasons_words_check CHECK (char_length(words) BETWEEN 3 AND 140),
  source_url text CONSTRAINT prospect_reasons_source_url_check CHECK (source_url ~* '^https?://' AND char_length(source_url) <= 2000),
  -- A listening mention's id, a Fennec acquisition prospect's id, a score crossing's id.
  source_ref text,
  seen_at timestamptz NOT NULL,
  -- 60 days after it was seen, by default.
  expires_at timestamptz NOT NULL,
  added_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT prospect_reasons_about_check CHECK (prospect_id IS NOT NULL OR company_key IS NOT NULL)
);
CREATE INDEX prospect_reasons_prospect_idx ON prospect_reasons (prospect_id, seen_at DESC) WHERE prospect_id IS NOT NULL;
CREATE INDEX prospect_reasons_company_idx ON prospect_reasons (company_key, seen_at DESC) WHERE company_key IS NOT NULL;

CREATE TABLE channel_permissions (
  id text PRIMARY KEY,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  channel text NOT NULL CONSTRAINT channel_permissions_channel_check CHECK (channel IN ('outreach', 'whatsapp')),
  -- refused: a No to the one ask, never asked again.
  state text NOT NULL CONSTRAINT channel_permissions_state_check CHECK (state IN ('granted', 'withdrawn', 'refused')),
  -- The exact words they agreed to, which name the company.
  wording text CONSTRAINT channel_permissions_wording_check CHECK (char_length(wording) <= 1000),
  source text NOT NULL CONSTRAINT channel_permissions_source_check CHECK (source IN ('ask_page', 'form', 'person', 'culpeo', 'import')),
  -- The time, the page or form, the request's browser (shown to managers only, as a sign-up's evidence is).
  evidence jsonb,
  recorded_by text REFERENCES users(id) ON DELETE SET NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX channel_permissions_contact_idx ON channel_permissions (contact_id, channel, at DESC);
