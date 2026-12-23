-- Tags on short links (round A, the small wins, step 5): at most ten, each cleaned as a contact's tag is, kept sorted and
-- unique. They group and filter links and change nothing about where one goes, so they are not in what a person
-- approves.
ALTER TABLE short_links ADD COLUMN tags text[] NOT NULL DEFAULT '{}'
  CONSTRAINT short_links_tags_check CHECK (cardinality(tags) <= 10);
CREATE INDEX short_links_tags_idx ON short_links USING gin (tags);
