-- Outreach (round B, B6, the engine's review fixes, 7 Dec 2026): people a Fennec rule or a journey adds while the
-- sequence's `rule_entries` is off wait for a person (DESIGN 9.5, "else they wait"), apart from those at the day's
-- limit, whom the engine lets in as each day opens. Only a person lets an `entries_off` waiter in.
ALTER TABLE enrolments DROP CONSTRAINT enrolments_held_by_check;
ALTER TABLE enrolments
  ADD CONSTRAINT enrolments_held_by_check CHECK (held_by IN ('ask', 'daily_limit', 'rule_change', 'start', 'handover', 'entries_off'));
