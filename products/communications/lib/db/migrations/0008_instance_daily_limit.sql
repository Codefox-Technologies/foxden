-- The instance daily cap is an operator setting (COMMUNICATIONS_AI_INSTANCE_DAILY_LIMIT, 1-10000, default 200):
-- the reservation counter must be able to reach it. Per-inbox caps keep their own policy checks.
alter table ai_daily_budgets drop constraint ai_daily_budgets_reserved_check;
alter table ai_daily_budgets add constraint ai_daily_budgets_reserved_check check (reserved between 1 and 10000);
