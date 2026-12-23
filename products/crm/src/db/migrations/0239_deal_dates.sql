-- Fennec, 0239: a date on a deal can remind.
--
-- 1. deals.renews_on: when a won deal comes up for renewal. Offered on the deal's page once it is won, empty until
--    somebody sets it.
-- 2. A rule trigger, deal_date_near: a date on the deal (built in, or a custom field) is the rule's number of days
--    away. Fired by the daily look (modules/deals/date-rules.ts). No rule is written, so nothing fires until a team
--    makes one.
--
-- 3. automation_dates_seen: the dates a rule is done with, told of or already near when the rule was saved, so a rule
--    tells of each date once and a new rule leaves the old ones alone.
--
-- Enum recreated as 0190 did (house rule: no ALTER TYPE ADD VALUE) via rename and swap; automation_rules.trigger is
-- the only column of this type and has no default.
--
-- To undo on a test database: DROP TABLE automation_dates_seen, delete the deal_date_near rules, swap the type back without the value, and
--   ALTER TABLE deals DROP COLUMN renews_on; DELETE FROM schema_migrations WHERE name = '0239_deal_dates.sql';
SET LOCAL lock_timeout = '5s';

ALTER TABLE deals ADD COLUMN renews_on date;

ALTER TYPE rule_trigger RENAME TO rule_trigger_old;

CREATE TYPE rule_trigger AS ENUM (
  'deal_created',
  'deal_stage_changed',
  'deal_idle',
  'deal_warmth_dropped',
  'task_overdue',
  'email_opened',
  'email_clicked',
  'email_bounced',
  'contact_created',
  'sow_signed',
  'lead_created',
  'deal_date_near'
);

ALTER TABLE automation_rules
  ALTER COLUMN trigger TYPE rule_trigger
  USING (trigger::text::rule_trigger);

DROP TYPE rule_trigger_old;

CREATE TABLE automation_dates_seen (
  rule_id  text NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
  deal_id  text NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  field    text NOT NULL,
  day      text NOT NULL,     -- YYYY-MM-DD, as a custom field keeps it
  told     boolean NOT NULL,  -- false: only old when the rule was saved, so told of if the rule's days get fewer
  PRIMARY KEY (rule_id, deal_id, field, day)
);
CREATE INDEX automation_dates_seen_deal_idx ON automation_dates_seen (deal_id);
