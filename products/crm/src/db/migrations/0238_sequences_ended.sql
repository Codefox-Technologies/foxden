-- Fennec, 0238: Fennec no longer sends follow-up sequences. This is the one row that says what became of the people
-- who were in one when the build that stopped sending first ran (src/modules/sequences/ended.ts): how many ended here,
-- with a line on each person's record, and how many were kept for a linked product to take over. A manager sees it on
-- their first screen until one of them has read it. The id is fixed: one row at most.
--
-- Nothing is dropped. sequences, sequence_steps and sequence_enrollments keep every row, as the history of what was
-- sent and as what a hand-over still reads.
CREATE TABLE sequences_ended (
  id text PRIMARY KEY DEFAULT 'one' CHECK (id = 'one'),
  ended_at timestamptz NOT NULL DEFAULT now(),
  ended integer NOT NULL DEFAULT 0,
  handed integer NOT NULL DEFAULT 0,
  read_at timestamptz,
  read_by text REFERENCES users(id) ON DELETE SET NULL
);
