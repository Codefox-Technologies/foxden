-- Scoring (lib/scoring/activity): one row per thing a known person did that Growth saw (opened a campaign, answered a
-- form, asked for a guide, viewed a page on the company's site), written idempotently by its origin. Each row names the
-- row it came from with that reference's own ON DELETE CASCADE, so an activity never outlives what it records: an
-- erase, a visit objection, a keeping sweep or a source's own delete takes it, and (later) its points, with no code in
-- those areas. Each reference has its own named check (round B's foundation, section 1), so an area that adds a kind
-- and its reference adds a check of its own and never redefines another's: B2's `site_event` reference is added in the
-- joins block by whichever of the two lands second.

CREATE TABLE contact_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  kind text NOT NULL CONSTRAINT contact_activity_kind_check CHECK (kind IN ('email_open', 'email_click', 'signup', 'form_answer', 'guide',
    'survey_answer', 'unsubscribed', 'page_view', 'site_event', 'points')),
  -- The seam for a later server-side event source (DESIGN 3.7): it adds 'server' here and in the match.
  source text NOT NULL DEFAULT 'growth' CONSTRAINT contact_activity_source_check CHECK (source IN ('growth', 'site')),
  at timestamptz NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  -- False for anything back-filled: it gives points, and never starts or wakes a journey.
  live boolean NOT NULL,
  object_id text CONSTRAINT contact_activity_object_check CHECK (char_length(object_id) <= 40),
  key text CONSTRAINT contact_activity_key_check CHECK (char_length(key) <= 300),
  value text CONSTRAINT contact_activity_value_check CHECK (char_length(value) <= 300),
  detail jsonb NOT NULL DEFAULT '{}' CONSTRAINT contact_activity_detail_check CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 512),
  origin text NOT NULL CONSTRAINT contact_activity_origin_check CHECK (char_length(origin) <= 80),
  email_event_id bigint REFERENCES email_events(id) ON DELETE CASCADE,
  signup_id text REFERENCES form_signups(id) ON DELETE CASCADE,
  guide_request_id text REFERENCES guide_requests(id) ON DELETE CASCADE,
  survey_answer_id text REFERENCES survey_answers(id) ON DELETE CASCADE,
  consent_event_id text REFERENCES consent_events(id) ON DELETE CASCADE,
  visit_id bigint REFERENCES site_visits(id) ON DELETE CASCADE,
  CONSTRAINT contact_activity_origin_key UNIQUE (origin),
  -- Each reference belongs to its kinds, and each kind holds its reference: one check per reference or kind.
  CONSTRAINT contact_activity_email_ref CHECK ((kind IN ('email_open', 'email_click')) = (email_event_id IS NOT NULL)),
  CONSTRAINT contact_activity_signup_ref CHECK (signup_id IS NULL OR kind IN ('signup', 'form_answer')),
  CONSTRAINT contact_activity_signup_kind CHECK (kind <> 'signup' OR signup_id IS NOT NULL),
  CONSTRAINT contact_activity_guide_ref CHECK (guide_request_id IS NULL OR kind IN ('guide', 'form_answer')),
  CONSTRAINT contact_activity_guide_kind CHECK (kind <> 'guide' OR guide_request_id IS NOT NULL),
  -- A form's answer names its sign-up or its guide request, never both (surveys and site capture, B4, restate this one
  -- check when its Pampas answers add their reference).
  CONSTRAINT contact_activity_form_answer_ref CHECK (kind <> 'form_answer' OR num_nonnulls(signup_id, guide_request_id) = 1),
  CONSTRAINT contact_activity_survey_ref CHECK ((kind = 'survey_answer') = (survey_answer_id IS NOT NULL)),
  CONSTRAINT contact_activity_unsubscribed_ref CHECK ((kind = 'unsubscribed') = (consent_event_id IS NOT NULL)),
  CONSTRAINT contact_activity_page_view_ref CHECK ((kind = 'page_view') = (visit_id IS NOT NULL)),
  -- A person's manual points (lib/scoring/people.ts) come from no source row.
  CONSTRAINT contact_activity_points_ref CHECK (kind <> 'points' OR num_nonnulls(email_event_id, signup_id, guide_request_id, survey_answer_id, consent_event_id, visit_id) = 0)
);
CREATE INDEX contact_activity_contact_idx ON contact_activity (contact_id, at DESC);
CREATE INDEX contact_activity_live_idx ON contact_activity (kind, seen_at, id) WHERE live;
CREATE INDEX contact_activity_seen_idx ON contact_activity (seen_at, id);
CREATE INDEX contact_activity_at_idx ON contact_activity (at, id);
-- One partial index per reference, so a cascade from a swept source row is an index lookup, never a scan.
CREATE INDEX contact_activity_email_event_idx ON contact_activity (email_event_id) WHERE email_event_id IS NOT NULL;
CREATE INDEX contact_activity_signup_idx ON contact_activity (signup_id) WHERE signup_id IS NOT NULL;
CREATE INDEX contact_activity_guide_request_idx ON contact_activity (guide_request_id) WHERE guide_request_id IS NOT NULL;
CREATE INDEX contact_activity_survey_answer_idx ON contact_activity (survey_answer_id) WHERE survey_answer_id IS NOT NULL;
CREATE INDEX contact_activity_consent_event_idx ON contact_activity (consent_event_id) WHERE consent_event_id IS NOT NULL;
CREATE INDEX contact_activity_visit_idx ON contact_activity (visit_id) WHERE visit_id IS NOT NULL;

-- Where the feed (`scoring.feed`) has read each source to: the last row's time and id, read back exactly.
CREATE TABLE activity_cursors (
  name text PRIMARY KEY CONSTRAINT activity_cursors_name_check CHECK (name IN ('email_events', 'signups', 'guide_requests', 'guide_downloads',
    'survey_answers', 'unsubscribes', 'scoring')),
  at timestamptz,
  seq text
);

-- What a person did past the day's 200 rows, counted and not kept (their Activity page says so).
CREATE TABLE activity_overflow (
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  day date NOT NULL,
  n integer NOT NULL CONSTRAINT activity_overflow_n_check CHECK (n > 0),
  PRIMARY KEY (contact_id, day)
);
