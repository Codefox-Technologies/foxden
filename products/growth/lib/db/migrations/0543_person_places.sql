-- A person's own place at a posting service (the review of 6 Dec 2026, N3): kept when Growth opens a service's
-- connect page for the person, or adds an account of theirs from it, so that when they leave their place is removed
-- (or the managers told) at every service they had one, with no account added in Growth too, and only once.
CREATE TABLE social_person_places (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service text NOT NULL,
  place_key text NOT NULL,
  made_at timestamptz NOT NULL DEFAULT now(),
  -- Once removed (or found gone, or left to the managers): what happened, and when. Never done twice.
  removed_at timestamptz,
  removal text CHECK (removal IN ('removed', 'none', 'by_hand')),
  PRIMARY KEY (user_id, service)
);
