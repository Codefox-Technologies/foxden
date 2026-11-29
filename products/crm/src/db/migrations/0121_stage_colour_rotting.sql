-- Pipeline stages, editable (Corwin, 20 Oct): a stage's own colour and how long
-- an open opportunity may sit in it before the board calls it stuck.
--
-- `color` is one of the categorical hues the stage chips already wear
-- (common/tones.ts HUES), never a free hex. NULL keeps today's look: the hue
-- of the stage's place in the pipeline (stageHues in components/ui.tsx).
-- `rotting_days` NULL is the global 30 days (STUCK_DAYS in
-- modules/deals/board-focus.ts).
--
-- Two nullable columns with no default: a catalogue change, no rewrite. To undo
-- on a test database: DROP COLUMN color, rotting_days; production rolls back
-- the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE pipeline_stages
  ADD COLUMN color text CHECK (color IN ('blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'gray')),
  ADD COLUMN rotting_days integer CHECK (rotting_days BETWEEN 1 AND 365);
