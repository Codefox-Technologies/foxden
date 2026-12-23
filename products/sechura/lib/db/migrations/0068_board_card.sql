-- Lane CFG-CARD: a board's item card layout (lib/core/card/layout.ts): which fields sit at the top
-- of the card and in what order, the fields pane's sections, the fields kept off the card, and the
-- tabs. The board's own configuration, changed by `update_board` (`set.card`) through change sets
-- like the rest of it, so it is in the model, history, rollback and the workspace file.
--
-- NULL is the card as it has always been (the default every part of a layout falls back to), so
-- no existing board changes until someone customises its card. A nullable column without a
-- default is a catalogue change only: no table is rewritten, and no record table is touched, so it
-- costs the same on a board of 100k records as on an empty one.

ALTER TABLE board ADD COLUMN card jsonb CHECK (card IS NULL OR jsonb_typeof(card) = 'object');
