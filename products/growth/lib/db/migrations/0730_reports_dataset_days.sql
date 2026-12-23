-- Reports (C3 step 3): the days four datasets read every question by, where the owning area indexed its rows by
-- something else first, so a period across all of them read the whole table. Journeys asks a period of every journey's
-- steps (`journey_step_runs`, by journey first), Surveys and reviews a period of every survey's answers (by survey
-- first), Pages and forms a period of every page's views (`page_visits`, by page first) and the blog a period of every
-- post's and page's views (`blog_visits`, by target first). Nothing else changes.

CREATE INDEX IF NOT EXISTS journey_step_runs_started_at_idx ON journey_step_runs (started_at);
CREATE INDEX IF NOT EXISTS survey_answers_answered_at_idx ON survey_answers (answered_at);
CREATE INDEX IF NOT EXISTS page_visits_day_idx ON page_visits (day);
CREATE INDEX IF NOT EXISTS blog_visits_day_idx ON blog_visits (day);
