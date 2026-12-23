-- Round B's foundation, the destinations sender's first edit for outgoing events (B1): an event's own reference on its
-- post, so the same event asked for twice is queued once per destination. Only outgoing events write it; every other
-- post leaves it null and the index ignores it.
ALTER TABLE destination_posts ADD COLUMN event_ref text;
CREATE UNIQUE INDEX destination_posts_event_once ON destination_posts (destination_id, event_ref) WHERE event_ref IS NOT NULL;
