-- Revenue, the defaults pass (row T15): a browser's Global Privacy Control signal is a no to remembering and to ad
-- click ids where the company has it switched on, and it is on by default (as built). The switch is the company's, on
-- Settings, Site tracking (and `set_tracking_rules`'s `honour_gpc`); a tool may never turn it off, hold on or off (the
-- defaults review, M2; this note edited in place: the file is on no branch but this pass's).

ALTER TABLE revenue_settings ADD COLUMN honour_gpc boolean NOT NULL DEFAULT true;
