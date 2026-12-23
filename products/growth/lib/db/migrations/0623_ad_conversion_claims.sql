-- Exactly once in Growth's own record too (review M1): a send job claims the rows it sends, so two jobs for one ad
-- account never send the same rows; and an event Zernio is still retrying (or answered in doubt) is 'checking': read
-- back with GET /v1/events/{eventId} once its wait is over, never sent again.
ALTER TABLE ad_conversion_sends ADD COLUMN claimed_until timestamptz;
ALTER TABLE ad_conversion_sends DROP CONSTRAINT ad_conversion_sends_state_check;
ALTER TABLE ad_conversion_sends ADD CONSTRAINT ad_conversion_sends_state_check CHECK (state IN ('waiting', 'due', 'checking', 'sent', 'not_sent', 'refused', 'failed'));
DROP INDEX ad_conversion_sends_due_idx;
CREATE INDEX ad_conversion_sends_due_idx ON ad_conversion_sends (account_id, send_after) WHERE state IN ('waiting', 'due', 'checking');
