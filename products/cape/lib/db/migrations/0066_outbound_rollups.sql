-- Cape Calls — 0066: the outbound report's year, read fast (stage 10 P2, plan 07's 4d load proof).
--
-- 0064's day rollup is per agent × campaign × outcome: at BPO scale (288 agents dialling 80 a day) that is ~1.5 M rows a
-- year, and a year's report read them all (p95 7.7 s). Coarser rollups of the same buckets, as 0045 did for the agents
-- (`report_agent_user_days`), each read for what it alone can answer:
--  1. `report_attempt_campaign_days` — per campaign, every sum: the totals, the days and the rows by campaign.
--  2. `report_attempt_user_days` — per agent, every sum: the rows by agent.
--  3. `report_attempt_user_campaign_days` — per agent × campaign: any of the above once a campaign or an agent is chosen
--     (indexed on each).
--  4. `report_attempt_outcome_days` — per campaign × outcome, connects and contacts: the outcomes.
-- With an agent chosen, the outcomes are read from 0064's rollup through an index on the agent.
-- Every day is marked stale, so the rollups are drawn by the projector's next passes; a day is read from its slots until
-- then (slower, never different — 0042's rule).

CREATE TABLE report_attempt_user_campaign_days (LIKE report_attempt_days INCLUDING CONSTRAINTS);
ALTER TABLE report_attempt_user_campaign_days DROP COLUMN outcome;
ALTER TABLE report_attempt_user_campaign_days ADD PRIMARY KEY (client_id, day_start, user_id, campaign_id);
CREATE INDEX report_attempt_user_campaign_days_user_idx ON report_attempt_user_campaign_days (client_id, user_id, day_start);
CREATE INDEX report_attempt_user_campaign_days_campaign_idx ON report_attempt_user_campaign_days (client_id, campaign_id, day_start);

CREATE TABLE report_attempt_user_days (LIKE report_attempt_user_campaign_days INCLUDING CONSTRAINTS);
ALTER TABLE report_attempt_user_days DROP COLUMN campaign_id;
ALTER TABLE report_attempt_user_days ADD PRIMARY KEY (client_id, day_start, user_id);

CREATE TABLE report_attempt_campaign_days (LIKE report_attempt_user_campaign_days INCLUDING CONSTRAINTS);
ALTER TABLE report_attempt_campaign_days DROP COLUMN user_id;
ALTER TABLE report_attempt_campaign_days ADD PRIMARY KEY (client_id, day_start, campaign_id);

CREATE TABLE report_attempt_outcome_days (
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  day_start timestamptz NOT NULL CHECK (report_is_slot(day_start)),
  campaign_id text NOT NULL,
  outcome text NOT NULL,
  connects integer NOT NULL,
  contacts integer NOT NULL,
  PRIMARY KEY (client_id, day_start, campaign_id, outcome),
  CHECK (contacts <= connects)
);

CREATE INDEX report_attempt_days_user_idx ON report_attempt_days (client_id, user_id, day_start);
CREATE INDEX report_attempt_buckets_user_idx ON report_attempt_buckets (client_id, user_id, slot_start);

UPDATE report_days SET stale = true WHERE NOT stale;
