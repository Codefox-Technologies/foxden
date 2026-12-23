-- Reports (C3, the review's M4): Emails: sends puts each send on the day it went, or was tried, or was queued
-- (`coalesce(sent_at, first_attempt_at, queued_at)`), and no index covered that expression, so a period of sends read
-- the whole of `campaign_recipients`, the largest table. Nothing else changes.

CREATE INDEX IF NOT EXISTS campaign_recipients_report_at_idx ON campaign_recipients ((coalesce(sent_at, first_attempt_at, queued_at)));
