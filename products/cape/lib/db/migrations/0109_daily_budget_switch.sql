-- Cape, 0109: "Daily budget" on or off (Settings → Calling rules, Spending limits). On 18 Dec an agent was refused a call
-- for the day's budget with USD 0.05 really spent: Cape had no price for the number he dialled, so the one call set aside
-- more than the whole daily limit by itself. A manager who does not want Cape to stop calls for what they cost switches
-- this off: no call is then refused for daily spend at any scope (tenant, client, provider account). Every call still sets
-- its amount aside, is settled from its bill and is reported as before; only the comparison with the cap is skipped
-- (`lib/executor/reservations.ts` `headroom`). Calls a day and calls at once are not touched. The amounts stay stored.
--
-- On for every tenant, existing rows included, so nothing changes on deploy.
ALTER TABLE outbound_settings ADD COLUMN IF NOT EXISTS daily_budget_enabled boolean NOT NULL DEFAULT true;
