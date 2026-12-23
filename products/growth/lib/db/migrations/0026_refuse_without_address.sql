-- A missing postal address is advice, not a block (the defaults pass, 5 Dec 2026): a campaign or a journey's email may
-- go without one, and "Before it goes" says so. `refuse_without_address` is the workspace's setting that keeps the old
-- way (Settings, Sending, "Refuse to send without a postal address"; `set_company_address`): off by default.

ALTER TABLE instance_settings ADD COLUMN refuse_without_address boolean NOT NULL DEFAULT false;
