-- Pages depth (round C, C2), the outside review's M1: a publish while a page's test runs ends the test, with the
-- published version live for every visitor (lib/pages/pages.ts, endRunningTest). How it ended says so: `published`.

ALTER TABLE page_tests DROP CONSTRAINT page_tests_ended_how_check;
ALTER TABLE page_tests ADD CONSTRAINT page_tests_ended_how_check CHECK (ended_how IN ('kept', 'promoted', 'auto', 'published'));
