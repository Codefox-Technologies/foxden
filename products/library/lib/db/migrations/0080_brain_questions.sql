-- Library, 0080: what each of a brain run's questions to the model came to (H9, docs/brain.md "The gardener").
-- Additive: one nullable column on `brain_runs`; no row is rewritten and none is written, so every run already logged
-- reads NULL ("not recorded"), as it did before.
--
-- Production showed a gardener run ask 13 questions, get 13 answers and file nothing, with nothing saying why: the run
-- kept only the versions it read. `questions` is one entry per question, in the order asked: the page it was about
-- (an id; the run log names it only to an admin who may open it), the versions asked about together (hashed, so a
-- later run can tell the same question from a new one), what came of it (lib/brain/runs.ts `QUESTION_OUTCOMES`), how
-- many of the model's edits fit the page and how many did not, and the model's one-line reason. No page text: titles
-- are read at the time an admin reads the log. Kept and swept with its run (`run_log_days`).
--
-- This file's `applied_at` is also when the gardener's `suggest` option starts defaulting on: an organisation made
-- after it ran (a fresh install's) has it on, one made before has it off until an admin switches it on
-- (lib/brain/garden/options.ts `suggestsByDefault`), so an upgrade never starts suggesting links or merges by itself.

ALTER TABLE brain_runs ADD COLUMN questions jsonb CHECK (questions IS NULL OR jsonb_typeof(questions) = 'array');

-- The pages a gardener run searched by meaning and found nothing to suggest for, each as `<page id>:<version>`
-- (lib/brain/garden/run.ts `relatedByMeaning`): a later run leaves such a page out until it has a new version, so a
-- search that costs the database a second or so is not made again for nothing. Ids only; swept with its run.
ALTER TABLE brain_runs ADD COLUMN related_misses text[];
