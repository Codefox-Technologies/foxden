-- Who may be sent to an ad platform defaults to everyone who has not said no, for audiences and for conversions (the
-- defaults pass, 5 Dec 2026, row P1): all three rules are offered, "Only people who said yes to ads" first, and the
-- company chooses. A workspace whose rule no person ever set moves to the new default; one a person set keeps it.
-- "How this is lawful for us" becomes an optional note kept with a change of rule.
ALTER TABLE ad_settings ALTER COLUMN audience_rule SET DEFAULT 'unless_no';
ALTER TABLE ad_settings ALTER COLUMN conversion_rule SET DEFAULT 'unless_no';
UPDATE ad_settings SET audience_rule = 'unless_no', conversion_rule = 'unless_no' WHERE rule_set_at IS NULL;
