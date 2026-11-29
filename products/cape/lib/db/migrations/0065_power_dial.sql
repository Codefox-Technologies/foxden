-- Cape Calls — 0065: power dialling (plan 07 P3, stage 10).
--
-- 0053 said "Preview dialling stays the only dial mode"; that file is applied and never edited, so this one says what
-- changed: a campaign now says how its leads are dialled.
--
--  1. `campaigns.dial_mode`: `preview` (the agent presses Call on each lead; the default, and what every existing campaign
--     keeps) or `power` (after each call Cape takes her next lead and dials it, after `power_gap_seconds` — default 5,
--     0 to 30, D31). Power is one line per agent: the agent is always in her room before the customer is dialled (`03`
--     §3), so nobody is answered into silence and there is nothing to abandon (D30).
--  2. `power_runs` (`pwr_`): one agent's power run on one campaign — `running`, `paused` (she pressed Pause, or Cape paused
--     it with a `reason`), or `stopped` (final). A run belongs to one agent session: one open run per session (the
--     partial unique index), and it never outlives the session or an engine restart (the worker pauses every running
--     run when it starts; a run whose session ended reads as stopped `session_gone`). `calls` counts the calls it dialled;
--     `last_attempt_id` is the latest, so the next step can see that it was not placed for a reason that is not the
--     person's. Every call a run makes still crosses `dialInDecision`: the admission three times, the caps, the ledger.

ALTER TABLE campaigns
  ADD COLUMN dial_mode text NOT NULL DEFAULT 'preview',
  ADD COLUMN power_gap_seconds smallint NOT NULL DEFAULT 5,
  ADD CONSTRAINT campaigns_dial_mode CHECK (dial_mode IN ('preview', 'power')),
  ADD CONSTRAINT campaigns_power_gap CHECK (power_gap_seconds BETWEEN 0 AND 30);

CREATE TABLE power_runs (
  id text PRIMARY KEY, -- pwr_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  agent_session_id text NOT NULL REFERENCES agent_sessions(id) ON DELETE RESTRICT,
  campaign_id text NOT NULL REFERENCES campaigns(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'running',
  -- Why it is paused or stopped: the agent's own (`paused`, `stopped`), or Cape's (`no_lead_now`, `cap_reached`,
  -- `budget_reached`, `not_placed`, `session_gone`, `engine_restarted`, `campaign_not_power`).
  reason text,
  calls integer NOT NULL DEFAULT 0,
  last_attempt_id text,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  CONSTRAINT power_runs_state CHECK (state IN ('running', 'paused', 'stopped')),
  CONSTRAINT power_runs_reason CHECK ((state = 'running') = (reason IS NULL)),
  CONSTRAINT power_runs_ended CHECK ((state = 'stopped') = (ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX power_runs_one_open_idx ON power_runs (agent_session_id) WHERE state <> 'stopped';
CREATE INDEX power_runs_user_idx ON power_runs (user_id, started_at DESC);
