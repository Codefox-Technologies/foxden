-- A plan keeps its number after the number is archived. Counts and money still use whole units.
ALTER TABLE plans
  DROP CONSTRAINT plans_goal_kind_check,
  ALTER COLUMN goal_target TYPE numeric,
  ADD COLUMN goal_number_id text REFERENCES plan_numbers(id),
  ADD CONSTRAINT plans_goal_kind_check CHECK (goal_kind IN ('signups', 'deals', 'revenue', 'visits', 'replies', 'none', 'number', 'gain')),
  ADD CONSTRAINT plans_goal_number_pair CHECK ((goal_kind IN ('number', 'gain')) = (goal_number_id IS NOT NULL)),
  ADD CONSTRAINT plans_goal_units CHECK (goal_target < 'Infinity' AND (goal_number_id IS NOT NULL OR trunc(goal_target) = goal_target));
