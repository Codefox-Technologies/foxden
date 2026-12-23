-- Analytics (B2), the visitor estimate on Growth's own pages and the blog (DESIGN 2A.1, 14 A1): a page's (and a blog
-- target's: a post, the index or a category) visitors, the visits that started on it, how many of those were one page,
-- and their seconds, per UTC day, beside the views the pages area and the blog already count. Nothing about a visitor.
CREATE TABLE page_visit_days (
  page_id text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  day date NOT NULL,
  visitors integer NOT NULL DEFAULT 0 CONSTRAINT page_visit_days_visitors_check CHECK (visitors >= 0),
  visits integer NOT NULL DEFAULT 0 CONSTRAINT page_visit_days_visits_check CHECK (visits >= 0),
  bounces integer NOT NULL DEFAULT 0 CONSTRAINT page_visit_days_bounces_check CHECK (bounces >= 0),
  visit_seconds bigint NOT NULL DEFAULT 0 CONSTRAINT page_visit_days_visit_seconds_check CHECK (visit_seconds >= 0),
  PRIMARY KEY (page_id, day)
);

CREATE TABLE blog_visit_days (
  target text NOT NULL CONSTRAINT blog_visit_days_target_check CHECK (char_length(target) BETWEEN 1 AND 64),
  day date NOT NULL,
  visitors integer NOT NULL DEFAULT 0 CONSTRAINT blog_visit_days_visitors_check CHECK (visitors >= 0),
  visits integer NOT NULL DEFAULT 0 CONSTRAINT blog_visit_days_visits_check CHECK (visits >= 0),
  bounces integer NOT NULL DEFAULT 0 CONSTRAINT blog_visit_days_bounces_check CHECK (bounces >= 0),
  visit_seconds bigint NOT NULL DEFAULT 0 CONSTRAINT blog_visit_days_visit_seconds_check CHECK (visit_seconds >= 0),
  PRIMARY KEY (target, day)
);

-- The day's open visit of each code on Growth's own pages and the blog, which keep no visit rows: by surface (a page
-- host, `page:<host>`, or the blog's, `blog:<host>`) and the code's day number, when the visit began and was last
-- seen, its pages, the page it began on and what the code opened today (at most 50). Kept for its day only: deleted at
-- the day's turn with the salt, so a restart or a second process finds the day's visitors and never counts them twice.
CREATE TABLE analytics_day_visits (
  surface text NOT NULL CONSTRAINT analytics_day_visits_surface_check CHECK (char_length(surface) BETWEEN 1 AND 300),
  day date NOT NULL,
  day_number integer NOT NULL CONSTRAINT analytics_day_visits_day_number_check CHECK (day_number >= 0),
  started_at timestamptz NOT NULL,
  last_at timestamptz NOT NULL,
  pages integer NOT NULL CONSTRAINT analytics_day_visits_pages_check CHECK (pages >= 1),
  entry text NOT NULL CONSTRAINT analytics_day_visits_entry_check CHECK (char_length(entry) BETWEEN 1 AND 64),
  seen text[] NOT NULL CONSTRAINT analytics_day_visits_seen_check CHECK (cardinality(seen) BETWEEN 1 AND 50),
  PRIMARY KEY (surface, day, day_number)
);

-- A tool's raise of these switches (back to telling visitors apart) waiting for a person, as revenue's settings row
-- keeps its rules' asks: merged per key, the latest word on a key settling its earlier ask.
ALTER TABLE analytics_settings
  ADD COLUMN asked jsonb,
  ADD COLUMN asked_by text REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN asked_at timestamptz,
  ADD COLUMN ask_note text CONSTRAINT analytics_settings_ask_note_check CHECK (char_length(ask_note) <= 500),
  ADD COLUMN sent_back_note text CONSTRAINT analytics_settings_sent_back_note_check CHECK (char_length(sent_back_note) <= 300);
