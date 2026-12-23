-- Outgoing events (round B, B1, its migration A): which of Growth's events each destination takes, what each post says
-- about a person, its day's limit, and what the limit skipped. Posts ride round A's destination_posts as source
-- 'event' (0450), each with its event's reference (0452) and the contact it is about (journeys' 0411, ON DELETE
-- CASCADE, so erasing a contact deletes its waiting posts). The catalogue of types is lib/outgoing-events/catalogue.ts,
-- not this table: a type stays chosen while the catalogue names it.

CREATE TABLE destination_events (
  destination_id text NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  event_type text NOT NULL CONSTRAINT destination_events_type_check CHECK (event_type ~ '^growth\.[a-z_]+\.[a-z_]+$' AND char_length(event_type) <= 64),
  chosen_by text REFERENCES users(id) ON DELETE SET NULL,
  chosen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (destination_id, event_type)
);
-- The emit's one read: the destinations that chose this type.
CREATE INDEX destination_events_type_idx ON destination_events (event_type, destination_id);

-- What each event post says about a person: their Growth id, and their email address unless a person turned it off for
-- this destination (the owner's ruling on defaults, 5 Dec 2026: on by default, every kind). Who changed it last, and when.
ALTER TABLE destinations ADD COLUMN carries_email boolean NOT NULL DEFAULT true;
ALTER TABLE destinations ADD COLUMN carries_email_by text REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE destinations ADD COLUMN carries_email_at timestamptz;
-- Event posts one destination takes in a UTC day; past it they are counted and not sent. A fence against a mistaken
-- choice, set by a person who can manage Growth on the destination's page.
ALTER TABLE destinations ADD COLUMN event_daily_cap integer NOT NULL DEFAULT 50000
  CONSTRAINT destinations_event_daily_cap_check CHECK (event_daily_cap BETWEEN 1000 AND 500000);

-- The limit counts a destination's event posts since the start of the UTC day from the posts themselves (no counter row
-- for two acts to wait on): this index keeps that count to the destination's own events.
CREATE INDEX destination_posts_event_day_idx ON destination_posts (destination_id, created_at) WHERE source = 'event';

-- Each destination's events skipped past its limit, by UTC day: the record page's figure, and the first of a day tells
-- the managers once. Kept 35 days.
CREATE TABLE destination_event_days (
  destination_id text NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  day date NOT NULL,
  skipped integer NOT NULL DEFAULT 0 CONSTRAINT destination_event_days_skipped_check CHECK (skipped >= 0),
  PRIMARY KEY (destination_id, day)
);
CREATE INDEX destination_event_days_day_idx ON destination_event_days (day);
