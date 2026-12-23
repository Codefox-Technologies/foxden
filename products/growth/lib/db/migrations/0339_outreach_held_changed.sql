-- Outreach (round B, B6, the engine's review fixes, 7 Dec 2026): someone let in who waited for a day's room starts on
-- the version live on that day, and only if what would go to them is still what was released (their print); if a
-- publish, a signature or a rule changed it meanwhile, they wait for a person again (`changed`), never start on words
-- nobody read.
ALTER TABLE enrolments DROP CONSTRAINT enrolments_held_by_check;
ALTER TABLE enrolments
  ADD CONSTRAINT enrolments_held_by_check CHECK (held_by IN ('ask', 'daily_limit', 'rule_change', 'start', 'handover', 'entries_off', 'changed'));
