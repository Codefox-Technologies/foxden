-- Library, 0075: why a brain run's model call failed (docs/brain.md, "The door to the model"). Additive: one nullable
-- column on `brain_runs`; no row is rewritten, so every run already logged reads NULL, as it did before.
--
-- A run that stopped on a failed call said only `unavailable`, whether the model's answer was cut off at its length
-- limit, came back with no text, was not in the shape asked for, was declined, or never arrived: the cause was
-- visible only in Admin's usage rows. `ai_failure` is why the run's latest model call failed, as a code
-- (lib/brain/runs.ts `AI_FAILURE_WORDS`: cut-off, empty, wrong-shape, refused, limited, unreachable), NULL again once a
-- call answers; read by admins on Settings, Brain and over MCP (`brain_runs`). `reason` keeps its values. Codes only,
-- never a model's words, shaped like `reason`.

ALTER TABLE brain_runs ADD COLUMN ai_failure text CHECK (ai_failure IS NULL OR ai_failure ~ '^[a-z][a-z0-9-]{0,39}$');
