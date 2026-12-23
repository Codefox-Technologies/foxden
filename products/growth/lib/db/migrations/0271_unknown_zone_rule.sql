-- Revenue, the defaults pass (row T2): a visitor whose time zone places nobody (none, UTC, GMT, every Etc/ zone) follows
-- the rule for everywhere else, as the benchmarks count them. Asking them first, whatever the other rules say, is the
-- company's choice on Settings, Site tracking (and `set_tracking_rules`'s `rule_unknown`).

ALTER TABLE revenue_settings ADD COLUMN rule_unknown text NOT NULL DEFAULT 'elsewhere'
  CONSTRAINT revenue_settings_rule_unknown_check CHECK (rule_unknown IN ('ask', 'elsewhere'));
