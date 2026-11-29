-- Cape Calls — 0045: agent figures and "my today" from the Reports projector (plan 02 P5, stage 4c; founder decision
-- D6: leads see per-agent figures, agents see only their own, no leaderboard).
--
--  1. `report_agent_facts` — one row per (call, agent): her part in one call, re-derived whole by the projector like
--     every other fact (MP-2). Her segments are her agent legs with confirmed media, less a consult she only advised
--     on (ruling I2, 0041: a colleague has a call only once the caller became hers, `consults.target_took_at`). Talk is
--     her confirmed join to her leave, both on our clock (CL-7), minus the caller's confirmed holds while she had the
--     call; a join with no time on our clock is unknown talk (NULL), never 0. Hold is those holds. Wrap is her leave
--     to the first of: her wrap-up, the wrap-up grace (300 s, `WRAPUP_GRACE_SECONDS`) and her next call — the same
--     window the Team screen shows as "wrap-up"; when no wrap-up ended it, it is `wrap_inferred`. A call still open
--     (no leave yet) is kept for "my today" but counts nowhere until it closes. `slot_start` is the slot her leave
--     fell in (BK-4: a segment counts where it closes); `wrap_slot` the slot her wrap ended in.
--  2. `report_cleared_facts` — a worklist item marked done, or a callback closed as done or called (0038), by whom
--     and in the slot it was cleared: "callbacks cleared" on Today and per agent.
--  3. `report_agent_buckets` — per (client, agent, line, slot): calls, segments, talk (sum over the calls whose talk is
--     known, `talk_n` of them; `unknown_n` untimed), hold, wrap (`wrap_n` wraps ended here, `wrap_inferred_n` by the
--     grace or the next call), cleared. Sums only (MP-3); `report_agent_days` is its daily rollup (0042's pattern), and
--     `report_agent_user_days` the same day over every line (what a report with no line filter reads).
--  4. `report_wakes` — a call whose wrap is still open has nothing more to log when the grace runs out, so the
--     projector wakes it then and derives it again (nothing else is time-driven in the projector).
--
-- Agent figures are about the people who work the calls (data subjects, `02` PD-5 item 8): they are read only by
-- leads and admins (`/api/reports`) and by the agent herself (`/api/agent/today`).

CREATE TABLE report_agent_facts (
  interaction_id text NOT NULL,
  user_id text NOT NULL,
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  number_id text NOT NULL,
  direction text NOT NULL,
  -- Plan 03 P2: false for a call she dialled that nobody answered — on her tape, but no call taken and no talk.
  connected boolean NOT NULL,
  segments integer NOT NULL CHECK (segments >= 1),
  -- Where the call sits on her day: her first join, else when her first leg was minted.
  at timestamptz NOT NULL,
  joined_at timestamptz,
  left_at timestamptz,
  slot_start timestamptz CHECK (slot_start IS NULL OR report_is_slot(slot_start)),
  talk_ms bigint CHECK (talk_ms IS NULL OR talk_ms >= 0),
  hold_ms bigint CHECK (hold_ms IS NULL OR hold_ms >= 0),
  holds jsonb NOT NULL DEFAULT '[]',
  wrap_ms bigint CHECK (wrap_ms IS NULL OR wrap_ms >= 0),
  wrap_slot timestamptz CHECK (wrap_slot IS NULL OR report_is_slot(wrap_slot)),
  wrap_inferred boolean NOT NULL DEFAULT false,
  outcome text,
  PRIMARY KEY (interaction_id, user_id),
  -- Explicit IS [NOT] NULL on both sides: a CHECK that evaluates to NULL passes.
  CHECK ((left_at IS NULL) = (slot_start IS NULL)),
  CHECK ((wrap_ms IS NULL) = (wrap_slot IS NULL)),
  CHECK (wrap_ms IS NULL OR left_at IS NOT NULL),
  CHECK (wrap_ms IS NOT NULL OR NOT wrap_inferred),
  CHECK (connected OR (wrap_ms IS NULL AND talk_ms IS NOT NULL AND talk_ms = 0))
);
CREATE INDEX report_agent_facts_user_idx ON report_agent_facts (user_id, slot_start);
CREATE INDEX report_agent_facts_open_idx ON report_agent_facts (user_id, at) WHERE left_at IS NULL;
CREATE INDEX report_agent_facts_slot_idx ON report_agent_facts (client_id, slot_start) WHERE slot_start IS NOT NULL;
CREATE INDEX report_agent_facts_wrap_idx ON report_agent_facts (client_id, wrap_slot) WHERE wrap_slot IS NOT NULL;

CREATE TABLE report_cleared_facts (
  item_id text PRIMARY KEY, -- wli_ or cbk_
  interaction_id text NOT NULL,
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  number_id text NOT NULL,
  user_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('worklist', 'callback')),
  slot_start timestamptz NOT NULL CHECK (report_is_slot(slot_start))
);
CREATE INDEX report_cleared_facts_interaction_idx ON report_cleared_facts (interaction_id);
CREATE INDEX report_cleared_facts_slot_idx ON report_cleared_facts (client_id, slot_start);

CREATE TABLE report_agent_buckets (
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  user_id text NOT NULL,
  number_id text NOT NULL,
  slot_start timestamptz NOT NULL CHECK (report_is_slot(slot_start)),
  calls integer NOT NULL,
  segments integer NOT NULL,
  talk_ms bigint NOT NULL,
  talk_n integer NOT NULL,
  unknown_n integer NOT NULL,
  hold_ms bigint NOT NULL,
  wrap_ms bigint NOT NULL,
  wrap_n integer NOT NULL,
  wrap_inferred_n integer NOT NULL,
  cleared integer NOT NULL,
  PRIMARY KEY (client_id, user_id, number_id, slot_start),
  CHECK (talk_n + unknown_n = calls AND segments >= calls AND wrap_inferred_n <= wrap_n)
);
CREATE INDEX report_agent_buckets_slot_idx ON report_agent_buckets (client_id, slot_start);
-- "My today": one agent's slots since local midnight.
CREATE INDEX report_agent_buckets_user_idx ON report_agent_buckets (user_id, slot_start);

CREATE TABLE report_agent_days (LIKE report_agent_buckets INCLUDING CONSTRAINTS);
ALTER TABLE report_agent_days RENAME COLUMN slot_start TO day_start;
ALTER TABLE report_agent_days ADD PRIMARY KEY (client_id, day_start, user_id, number_id);
-- The same day over every line: a year with no line filter reads one row per agent per day, not one per line as well.
CREATE TABLE report_agent_user_days (LIKE report_agent_days INCLUDING CONSTRAINTS);
ALTER TABLE report_agent_user_days DROP COLUMN number_id;
ALTER TABLE report_agent_user_days ADD PRIMARY KEY (client_id, day_start, user_id);

CREATE TABLE report_wakes (
  interaction_id text PRIMARY KEY,
  wake_at timestamptz NOT NULL
);
CREATE INDEX report_wakes_due_idx ON report_wakes (wake_at);
