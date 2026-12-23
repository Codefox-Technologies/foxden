-- Revenue, after the round's review: a page from a browser that is not remembered because its site or its address has
-- reached the day's number of new remembered browsers is counted as dropped, with its own reason, so Check it is
-- working says why; and the daily sweep of remembered visits reads them by their last moment through an index.

ALTER TABLE site_drop_days DROP CONSTRAINT site_drop_days_reason_check;
ALTER TABLE site_drop_days ADD CONSTRAINT site_drop_days_reason_check CHECK (reason IN ('off', 'origin', 'program', 'prefetch', 'limit', 'busy', 'shape', 'remember'));
CREATE INDEX site_visits_last_at_idx ON site_visits (last_at);
