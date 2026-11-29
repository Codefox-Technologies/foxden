-- Cape Calls — 0074: the outbound report counts what the spec means (full review, outbound I1).
--
-- 0064 took Contact from the outcome's `humanAnswered` flag and counted every answer as a connect. `01` §1.3 makes
-- Contact the outcome's own `contact` flag (a Wrong number is human-answered, not a contact), and §1.2 separates a
-- connect (bridged to an agent) from an abandon (a person answered and no agent was there: `answered-without-agent`,
-- CB-21). So:
--  1. `report_attempt_facts.abandoned` — answered with no agent: a dial, never a connect, counted apart;
--  2. `abandoned` on the buckets and every day rollup of them (0064, 0066), and their one sum rule says a dial is a
--     connect, an abandon or one of the other results;
--  3. every outbound call is re-derived: the facts are derived (MP-1), so marking each call dirty, arriving when it was
--     dialled (0064's backfill), re-derives history under the new definitions — none of it held (LF-3) — and every day
--     is rolled up again from its slots.

ALTER TABLE report_attempt_facts ADD COLUMN abandoned boolean NOT NULL DEFAULT false;
ALTER TABLE report_attempt_facts ADD CONSTRAINT report_attempt_facts_abandoned_check
  CHECK (NOT (abandoned AND connected) AND (dialled OR NOT abandoned));

ALTER TABLE report_attempt_buckets ADD COLUMN abandoned integer NOT NULL DEFAULT 0;
ALTER TABLE report_attempt_buckets DROP CONSTRAINT report_attempt_buckets_check;
ALTER TABLE report_attempt_buckets ADD CONSTRAINT report_attempt_buckets_check CHECK (unknown_placement <= dials AND contacts <= connects
  AND connects + abandoned <= dials AND talk_n + talk_unknown_n = connects
  AND connects + abandoned + busy + no_answer + invalid + failed + cancelled + open = dials);

ALTER TABLE report_attempt_days ADD COLUMN abandoned integer NOT NULL DEFAULT 0;
ALTER TABLE report_attempt_days DROP CONSTRAINT report_attempt_buckets_check;
ALTER TABLE report_attempt_days ADD CONSTRAINT report_attempt_buckets_check CHECK (unknown_placement <= dials AND contacts <= connects
  AND connects + abandoned <= dials AND talk_n + talk_unknown_n = connects
  AND connects + abandoned + busy + no_answer + invalid + failed + cancelled + open = dials);

ALTER TABLE report_attempt_user_campaign_days ADD COLUMN abandoned integer NOT NULL DEFAULT 0;
ALTER TABLE report_attempt_user_campaign_days DROP CONSTRAINT report_attempt_buckets_check;
ALTER TABLE report_attempt_user_campaign_days ADD CONSTRAINT report_attempt_buckets_check CHECK (unknown_placement <= dials AND contacts <= connects
  AND connects + abandoned <= dials AND talk_n + talk_unknown_n = connects
  AND connects + abandoned + busy + no_answer + invalid + failed + cancelled + open = dials);

ALTER TABLE report_attempt_user_days ADD COLUMN abandoned integer NOT NULL DEFAULT 0;
ALTER TABLE report_attempt_user_days DROP CONSTRAINT report_attempt_buckets_check;
ALTER TABLE report_attempt_user_days ADD CONSTRAINT report_attempt_buckets_check CHECK (unknown_placement <= dials AND contacts <= connects
  AND connects + abandoned <= dials AND talk_n + talk_unknown_n = connects
  AND connects + abandoned + busy + no_answer + invalid + failed + cancelled + open = dials);

ALTER TABLE report_attempt_campaign_days ADD COLUMN abandoned integer NOT NULL DEFAULT 0;
ALTER TABLE report_attempt_campaign_days DROP CONSTRAINT report_attempt_buckets_check;
ALTER TABLE report_attempt_campaign_days ADD CONSTRAINT report_attempt_buckets_check CHECK (unknown_placement <= dials AND contacts <= connects
  AND connects + abandoned <= dials AND talk_n + talk_unknown_n = connects
  AND connects + abandoned + busy + no_answer + invalid + failed + cancelled + open = dials);

INSERT INTO report_dirty (interaction_id, since_position, arrived_at)
SELECT a.interaction_id, COALESCE((SELECT log_position FROM report_cursor WHERE id = 'projector'), 0), max(a.created_at)
FROM outbound_attempts a GROUP BY a.interaction_id
ON CONFLICT (interaction_id) DO NOTHING;
UPDATE report_days SET stale = true WHERE NOT stale;
