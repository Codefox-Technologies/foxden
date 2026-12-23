-- Costs (lib/revenue/costs.ts, `adsDays`): whether ad spend covers a recorded cost's channel on its days is asked for
-- every recorded cost each time Results, the Costs page or the Revenue report is read. The counted ads' rows by channel
-- and day answer it with a range of this index rather than a read of the whole table.
CREATE INDEX IF NOT EXISTS marketing_costs_ads_by_channel_idx ON marketing_costs (channel_id, from_day) WHERE source = 'paid' AND removed_at IS NULL;
