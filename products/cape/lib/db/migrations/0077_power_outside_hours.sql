-- Cape Calls — 0077: a power run pauses at a closed window with its own reason (full review, outbound M2).
--
-- The line's hours, the SA sales hours (and their last five minutes) and a campaign's hours are the clock's, the same
-- for every South African lead, so a power step no longer lets 20 leads go behind the rest at closing time: the first
-- such refusal pauses the run `outside_hours` — a PowerReason (`lib/campaigns/power.ts`), so the list grows by one.

ALTER TABLE power_runs DROP CONSTRAINT power_runs_reason_known;
ALTER TABLE power_runs ADD CONSTRAINT power_runs_reason_known CHECK (reason IS NULL OR reason IN ('paused', 'stopped', 'no_lead_now',
  'cap_reached', 'budget_reached', 'not_placed', 'not_available', 'session_gone', 'engine_restarted', 'campaign_not_power', 'fennec_unreachable',
  'outside_hours'));
