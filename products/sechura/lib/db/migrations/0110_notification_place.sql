-- The bell reads a person's notices in order until a page is full (lib/core/inbox/inbox.ts). This is that order, so a
-- person with years of notices waits no longer than a new one.
CREATE INDEX notification_place_idx ON notification (recipient_id, (COALESCE(sort_key, event_id)) DESC, id DESC);
