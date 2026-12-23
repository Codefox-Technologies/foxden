-- The places Growth posts to outside itself (round A's foundation, 4 Dec 2026; the lead's ruling A5 L1 over A4 D4): one
-- table for every user of it, so a secret is sealed in one place and one Settings page lists them. A Slack channel's
-- incoming webhook, a Teams channel's Workflows address, or a webhook of the company's own that gets a signed JSON post
-- (signed as the suite signs its events). Listening's alert rules and journeys' webhook step post through it; each adds
-- its own columns on destination_posts in its own block, and its `source` value is here from the start.

CREATE TABLE destinations (
  id text PRIMARY KEY,
  kind text NOT NULL CONSTRAINT destinations_kind_check CHECK (kind IN ('slack', 'teams', 'webhook')),
  name text NOT NULL CONSTRAINT destinations_name_check CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  -- The address, sealed (salt growth.destination, the row's id as associated data): read only by the sender, never shown
  -- again, never in a tool's answer, an activity entry or a job's payload.
  address_sealed text NOT NULL,
  -- What a person knows it by: the host and the address's last four characters.
  address_hint text NOT NULL CONSTRAINT destinations_hint_check CHECK (char_length(address_hint) <= 120),
  -- A webhook's signing secret, made by Growth, sealed the same way (its id and "secret" as associated data), shown once
  -- when made or replaced; its last four characters for the record page.
  secret_sealed text,
  secret_hint text CONSTRAINT destinations_secret_hint_check CHECK (char_length(secret_hint) <= 8),
  state text NOT NULL DEFAULT 'on' CONSTRAINT destinations_state_check CHECK (state IN ('on', 'off', 'failing')),
  last_posted_at timestamptz,
  -- The last refusal in plain words, never the receiver's page.
  last_error text CONSTRAINT destinations_last_error_check CHECK (char_length(last_error) <= 300),
  failing_since timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT destinations_secret_webhook CHECK ((kind = 'webhook') = (secret_sealed IS NOT NULL)),
  CONSTRAINT destinations_failing_since CHECK ((state = 'failing') = (failing_since IS NOT NULL))
);
CREATE INDEX destinations_list_idx ON destinations (created_at, id);

-- One post to a destination: one request, tried again on the suite event router's schedule (eight attempts, a little over
-- a day). Its id is the request's x-codefox-event-id on every try, so a receiver can drop a repeat.
CREATE TABLE destination_posts (
  id text PRIMARY KEY,
  destination_id text NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  -- Who posted it: a test, a listening alert (A5), a journey's webhook step (A4).
  source text NOT NULL CONSTRAINT destination_posts_source_check CHECK (source IN ('test', 'alert', 'journey')),
  event_type text NOT NULL CONSTRAINT destination_posts_type_check CHECK (event_type ~ '^growth\.[a-z_]+(\.[a-z_]+)*$' AND char_length(event_type) <= 80),
  -- What it carried, as the record page says it ("A test", "3 alerts"): never a person's name or words.
  summary text NOT NULL CONSTRAINT destination_posts_summary_check CHECK (char_length(summary) BETWEEN 1 AND 120),
  -- The request's body, kept only while it may still go: cleared once it is posted, failed or dropped.
  body text CONSTRAINT destination_posts_body_check CHECK (octet_length(body) <= 65536),
  state text NOT NULL DEFAULT 'queued' CONSTRAINT destination_posts_state_check CHECK (state IN ('queued', 'sending', 'posted', 'failed', 'dropped')),
  attempts integer NOT NULL DEFAULT 0,
  next_at timestamptz NOT NULL DEFAULT now(),
  -- While it is being sent: a worker that dies leaves it to be sent again (the same id) once this passes.
  lease_until timestamptz,
  -- The receiver's last status, and a one-line reason in plain words (never its page).
  status integer,
  reason text CONSTRAINT destination_posts_reason_check CHECK (char_length(reason) <= 300),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT destination_posts_body_open CHECK (state IN ('queued', 'sending') OR body IS NULL)
);
CREATE INDEX destination_posts_due_idx ON destination_posts (destination_id, next_at) WHERE state IN ('queued', 'sending');
CREATE INDEX destination_posts_recent_idx ON destination_posts (destination_id, created_at DESC);
CREATE INDEX destination_posts_created_idx ON destination_posts (created_at);
