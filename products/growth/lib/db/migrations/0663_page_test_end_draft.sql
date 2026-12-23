-- Pages depth (round C, C2): a draft test can be ended before it ever starts (the card's "Drop it", end_page_test,
-- or an end that closes a tool's start ask). 0660's check let only a started test end; a start time belongs to a test
-- that has run, so it is asked of a running test alone.

ALTER TABLE page_tests DROP CONSTRAINT page_tests_started_check;
ALTER TABLE page_tests ADD CONSTRAINT page_tests_started_check CHECK (state <> 'running' OR started_at IS NOT NULL);
