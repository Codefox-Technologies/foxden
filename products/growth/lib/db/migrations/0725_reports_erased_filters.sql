-- Reports (C3, the review's L1): a saved report holds a definition, never data, yet a filter's value may be a person's
-- address or id as typed ("email is jane@harbour.test"). When that person is erased, the filter is taken off every
-- saved report (the report stays) and the time is kept here, so the report's page says a filter was taken off.

ALTER TABLE reports ADD COLUMN filters_dropped_at timestamptz;
