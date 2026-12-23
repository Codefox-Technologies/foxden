-- Listening's strip (lib/listening/copies.ts, the re-read's N19 and N20): when a forgotten author's quote is taken out of a
-- journey's live emails, the journey records which live version that was. It goes on only once a person publishes another
-- (resumeJourney compares the version, never two clocks), and a pause it already had (a person's, with who and why) is
-- kept as it was. Null for every journey until the strip holds one.
ALTER TABLE journeys ADD COLUMN quote_held_version text;
