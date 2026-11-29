-- Cape Calls — 0064: the outbound activity report (stage 10 P2, plan 07): dials, connects, contacts, talk time,
-- outcomes and results, by agent, by day (the reporting zone) and by campaign — derived by the Reports projector from
-- `outbound_attempts` like every other fact (MP-1/MP-2: re-derived whole, never patched).
--
--  1. `report_attempt_facts` — one row per `outbound_attempts` row. Its slot is the slot the dial was decided in
--     (`created_at`), so a call counts on the day it was dialled, and a late wrap-up re-derives the fact and restates
--     that slot (LF-2). The definitions (`lib/reports/outbound.ts`, one table test):
--       dialled      placement `placed` or `unknown` (ES-25: an unknown placement may have rung someone, so it counts);
--       not dialled  placement `never-executed` (shown apart, with its reason, `refusal`);
--       connected    dialled and the result is `answered`;
--       contact      connected and the wrap-up's outcome carries the `humanAnswered` flag in the set the call was wrapped
--                    up under — a voicemail machine is a connect, not a contact;
--       talk / hold  the dialling agent's own measure of the call (`report_agent_facts`: answer to her leave, less the
--                    caller's confirmed holds); NULL when it is not known, never 0;
--       outcome      the set's own label for the disposition; '~' a connected call with no wrap-up; '' not connected.
--     A pending attempt (placement not decided yet) is kept with every flag false and counts nowhere until it is.
--  2. `report_attempt_buckets` — per (client, agent, campaign, slot, outcome): sums only (MP-3). `campaign_id` is '' for
--     a call in no campaign.
--  3. `report_attempt_days` — its daily rollup (0042's pattern).
--
-- Backfill: every interaction with an attempt is marked dirty, arriving when it was dialled — so the projector derives
-- the history the same way it derives a new call (re-running it gives the same rows), and an old slot it adds to is
-- neither held (LF-3) nor called restated (the facts were always there).

CREATE TABLE report_attempt_facts (
  attempt_id text PRIMARY KEY,
  interaction_id text NOT NULL,
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  user_id text NOT NULL,
  campaign_id text NOT NULL,
  list_id text NOT NULL,
  number_id text NOT NULL,
  slot_start timestamptz NOT NULL CHECK (report_is_slot(slot_start)),
  placement text NOT NULL,
  result text,
  dialled boolean NOT NULL,
  not_dialled boolean NOT NULL,
  connected boolean NOT NULL,
  contact boolean NOT NULL,
  talk_ms bigint CHECK (talk_ms IS NULL OR talk_ms >= 0),
  hold_ms bigint CHECK (hold_ms IS NULL OR hold_ms >= 0),
  disposition text,
  outcome text NOT NULL,
  refusal text,
  CHECK (NOT (dialled AND not_dialled)),
  CHECK (dialled OR NOT connected),
  CHECK (connected OR NOT contact),
  CHECK (connected OR (talk_ms IS NULL AND hold_ms IS NULL AND outcome = ''))
);
CREATE INDEX report_attempt_facts_interaction_idx ON report_attempt_facts (interaction_id);
CREATE INDEX report_attempt_facts_slot_idx ON report_attempt_facts (client_id, slot_start);

CREATE TABLE report_attempt_buckets (
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  user_id text NOT NULL,
  campaign_id text NOT NULL,
  outcome text NOT NULL,
  slot_start timestamptz NOT NULL CHECK (report_is_slot(slot_start)),
  dials integer NOT NULL,
  unknown_placement integer NOT NULL,
  not_dialled integer NOT NULL,
  connects integer NOT NULL,
  contacts integer NOT NULL,
  talk_ms bigint NOT NULL,
  talk_n integer NOT NULL,
  talk_unknown_n integer NOT NULL,
  contact_talk_ms bigint NOT NULL,
  contact_talk_n integer NOT NULL,
  hold_ms bigint NOT NULL,
  busy integer NOT NULL,
  no_answer integer NOT NULL,
  invalid integer NOT NULL,
  failed integer NOT NULL,
  cancelled integer NOT NULL,
  open integer NOT NULL,
  PRIMARY KEY (client_id, user_id, campaign_id, outcome, slot_start),
  CHECK (unknown_placement <= dials AND contacts <= connects AND connects <= dials AND talk_n + talk_unknown_n = connects
    AND connects + busy + no_answer + invalid + failed + cancelled + open = dials)
);
CREATE INDEX report_attempt_buckets_slot_idx ON report_attempt_buckets (client_id, slot_start);

CREATE TABLE report_attempt_days (LIKE report_attempt_buckets INCLUDING CONSTRAINTS);
ALTER TABLE report_attempt_days RENAME COLUMN slot_start TO day_start;
ALTER TABLE report_attempt_days ADD PRIMARY KEY (client_id, day_start, user_id, campaign_id, outcome);

INSERT INTO report_dirty (interaction_id, since_position, arrived_at)
SELECT a.interaction_id, COALESCE((SELECT log_position FROM report_cursor WHERE id = 'projector'), 0), max(a.created_at)
FROM outbound_attempts a GROUP BY a.interaction_id
ON CONFLICT (interaction_id) DO NOTHING;
