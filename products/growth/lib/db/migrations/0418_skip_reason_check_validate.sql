-- Journeys and stages (round A, A4; review L10): validates the skip reason's check 0412 added NOT VALID. In a transaction
-- of its own, so it reads every row of campaign_recipients under a lock that lets writes go on (SHARE UPDATE EXCLUSIVE),
-- never under 0412's exclusive one.
ALTER TABLE campaign_recipients VALIDATE CONSTRAINT campaign_recipients_skip_reason_check;
