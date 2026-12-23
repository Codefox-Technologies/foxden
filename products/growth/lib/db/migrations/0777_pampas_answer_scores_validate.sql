-- Validates the check 0776 widened NOT VALID, in a transaction of its own, so it reads the activity under a lock that
-- lets writes go on.
ALTER TABLE contact_activity VALIDATE CONSTRAINT contact_activity_survey_ref;
