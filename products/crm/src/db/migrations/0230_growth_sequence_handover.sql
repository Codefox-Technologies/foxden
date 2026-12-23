-- Fennec, 0230: Fennec's sequences can be handed to Growth (the marketing app's outreach), once.
--
-- The hand-over is one transaction (src/modules/integrations/growth/sequences.ts): this row is written, every active
-- enrolment is stopped with `handed_to_growth`, and the snapshot Growth was answered with is kept, so a repeated
-- request answers the same snapshot. While the row exists Fennec's tick sends no sequence step, its automation's
-- enrol and stop ask Growth, and its sequence pages and tools say where sequences are now. One row at most: the id is
-- fixed. Not a settings key: the hand-over goes one way, through its door, and is never a value a person types.
CREATE TABLE growth_sequence_handover (
  id text PRIMARY KEY DEFAULT 'growth' CHECK (id = 'growth'),
  handed_at timestamptz NOT NULL DEFAULT now(),
  handed_by text REFERENCES users(id) ON DELETE SET NULL,
  snapshot jsonb NOT NULL
);
