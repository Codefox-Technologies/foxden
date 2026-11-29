-- Cape Calls — 0075: a power run can pause because Fennec did not answer (full review, outbound C1).
--
-- Every dial of a client linked to Fennec now asks Fennec about the number first, and is refused when Fennec has not
-- answered in the last minute (`fennec_unchecked`, D24 for every dial). A power run that meets that pauses with its own
-- reason, `fennec_unreachable` — a PowerReason (`lib/campaigns/power.ts`), so 0071's list of them grows by one.

ALTER TABLE power_runs DROP CONSTRAINT power_runs_reason_known;
ALTER TABLE power_runs ADD CONSTRAINT power_runs_reason_known CHECK (reason IS NULL OR reason IN ('paused', 'stopped', 'no_lead_now',
  'cap_reached', 'budget_reached', 'not_placed', 'not_available', 'session_gone', 'engine_restarted', 'campaign_not_power', 'fennec_unreachable'));
