-- When a journey's scan last finished a whole pass, and when its managers were told that its scan, or the moving of
-- its people, has not run when it should have (cleared once it has). A scan that dies never stops the next one: the
-- minute's tick queues a scan by the minute, not by the due time a dead job still holds.
ALTER TABLE journeys ADD COLUMN scanned_at timestamptz;
ALTER TABLE journeys ADD COLUMN stall_told_at timestamptz;
