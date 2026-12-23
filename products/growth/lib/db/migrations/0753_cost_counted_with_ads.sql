-- Costs (lib/revenue/costs.ts, `countedDay`): a cost a person recorded is not counted on the days ad spend read from a
-- platform covers its channel (the owner's ruling of 14 Dec 2026: the same spend is not counted twice), unless a person
-- who can manage says it is a different spend, "Count this as well as ad spend": then it counts on every one of its
-- days. Off for every cost, as before.
ALTER TABLE marketing_costs ADD COLUMN IF NOT EXISTS count_with_ads boolean NOT NULL DEFAULT false;
