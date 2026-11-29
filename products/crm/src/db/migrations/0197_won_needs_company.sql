-- Whether an opportunity needs a company to be won is a switch on the
-- pipeline's won stage, "Needs a company to win" (DEAL-16; the re-scan of 26
-- Oct, row B4). Until now wonRefusal (modules/deals/service.ts) refused every
-- win without a company, on every instance: a team selling to people, not
-- companies, could never win one.
--
-- On the won stage rather than the pipeline: its menu on the board is where
-- it shows, and the move to it already reads the stage, so the guard needs no
-- second read. A pipeline has one won stage (DEAL-15 is deferred).
--
-- Every won stage that exists keeps asking, as today, on every instance: that
-- was the product's rule, not one team's. A stage made from now on (a new
-- pipeline's) starts off. Pulse's own check, that the company matches its
-- qualification, still applies wherever Pulse is configured.
--
-- To undo on a test database: ALTER TABLE pipeline_stages DROP COLUMN
-- needs_company; production rolls back the image.
SET LOCAL lock_timeout = '5s';

ALTER TABLE pipeline_stages ADD COLUMN needs_company boolean NOT NULL DEFAULT false;

UPDATE pipeline_stages SET needs_company = true WHERE is_won;
