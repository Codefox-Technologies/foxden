-- An address taken off the do-not-mail list, and what Fennec made of it.
-- fennec_lift_of: when the entry that was taken off went on the list. Fennec was told of that entry by this time, so
-- the ask to take it back names it by it, and a later unsubscribe is never the one taken back. Null: nothing to ask.
-- fennec_lift_at, fennec_lift_by: when it was taken off, and the address of the person who did (null: the reader
-- themselves, by subscribing again). Fennec's own record says both.
-- fennec_lift_answer: null while the ask waits; 'allowed' (Fennec holds nothing for them now), 'kept' (Fennec has a
-- stop of its own for them), 'nobody' (nobody there has the address), 'older' (that Fennec does not know the ask yet:
-- asked again until it does).
ALTER TABLE suppressions
  ADD COLUMN fennec_lift_of timestamptz,
  ADD COLUMN fennec_lift_at timestamptz,
  ADD COLUMN fennec_lift_by text,
  ADD COLUMN fennec_lift_answer text
    CONSTRAINT suppressions_fennec_lift_answer_check CHECK (fennec_lift_answer IS NULL OR fennec_lift_answer IN ('allowed', 'kept', 'nobody', 'older'));
CREATE INDEX suppressions_fennec_lift_idx ON suppressions (fennec_lift_of)
  WHERE fennec_lift_of IS NOT NULL AND (fennec_lift_answer IS NULL OR fennec_lift_answer = 'older');
