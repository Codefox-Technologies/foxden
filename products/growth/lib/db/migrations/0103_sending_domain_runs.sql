-- How many checks in a row a sending domain has passed, or failed, counting only checks that answered: a journey pauses
-- for its domain on the second failure in a row and resumes by itself on the second pass in a row. A check that could
-- not be made (DNS did not answer) changes neither, nor the domain's status.
ALTER TABLE sending_domains
  ADD COLUMN passes_in_row integer NOT NULL DEFAULT 0,
  ADD COLUMN fails_in_row integer NOT NULL DEFAULT 0;
UPDATE sending_domains SET passes_in_row = 1 WHERE status = 'passing';
UPDATE sending_domains SET fails_in_row = 1 WHERE status = 'failing';
