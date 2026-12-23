-- Conversions (the design's 0244, ZERNIO-STEPS step 12; lib/paid/conversions.ts, collect.ts, match.ts, send.ts): what the
-- company counts as a result (a confirmed sign-up on its forms, or a deal won in Fennec), the ad accounts it is told to,
-- each happening of it, and each send to each account. Sends go through Zernio's events endpoint (one event per
-- happening and account, with Growth's own id, so a send repeated after a crash is one event at the platform).
--
-- A conversion keeps a copy of what a person released (its source, value and destinations, with the rule then in
-- force) and its fingerprint: a send reads that copy, never the conversion as it is now. Events from before it started
-- are sent only once a person releases "Send past events" (past_from).

CREATE TABLE ad_conversions (
  id text PRIMARY KEY,
  name text NOT NULL,
  source text NOT NULL CONSTRAINT ad_conversions_source_check CHECK (source IN ('signup', 'lead', 'deal_won')),
  -- {"forms": [..]} for sign-ups; empty: any.
  source_filter jsonb NOT NULL DEFAULT '{}'::jsonb,
  value_rule text NOT NULL DEFAULT 'none' CONSTRAINT ad_conversions_value_rule_check CHECK (value_rule IN ('none', 'fixed', 'deal')),
  fixed_value_minor bigint,
  fixed_currency text,
  state text NOT NULL DEFAULT 'draft' CONSTRAINT ad_conversions_state_check CHECK (state IN ('draft', 'waiting', 'live', 'paused', 'archived')),
  released jsonb,
  released_fingerprint text,
  released_by text REFERENCES users(id) ON DELETE SET NULL,
  released_at timestamptz,
  -- Events from then on are sent; earlier ones only from past_from, once a person released Send past events.
  started_from timestamptz,
  past_from timestamptz,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_by_agent boolean NOT NULL DEFAULT false,
  asked_at timestamptz,
  asked_what text CONSTRAINT ad_conversions_asked_what_check CHECK (asked_what IN ('start', 'release_changes', 'resume', 'past_events')),
  asked_fingerprint text,
  ask_note text,
  -- Past events: how many the ask counted.
  ask_count integer,
  sent_back_reason text,
  sent_back_by text REFERENCES users(id) ON DELETE SET NULL,
  sent_back_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ad_conversions_waiting_idx ON ad_conversions (asked_at) WHERE asked_at IS NOT NULL;

CREATE TABLE ad_conversion_destinations (
  conversion_id text NOT NULL REFERENCES ad_conversions(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES ad_accounts(id),
  -- Where at the platform: {"id": <Zernio's destination id: a Meta pixel, a Google conversion action, a LinkedIn
  -- rule>, "eventName": <the event's name there>}.
  target jsonb NOT NULL,
  target_name text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  PRIMARY KEY (conversion_id, account_id)
);

CREATE TABLE ad_conversion_events (
  id text PRIMARY KEY,
  conversion_id text NOT NULL REFERENCES ad_conversions(id) ON DELETE CASCADE,
  contact_id text REFERENCES contacts(id) ON DELETE SET NULL,
  -- The sign-up's id, or Fennec's deal id.
  source_ref text NOT NULL,
  kind text NOT NULL CONSTRAINT ad_conversion_events_kind_check CHECK (kind IN ('happened', 'taken_back', 'value_changed')),
  -- A deal won, reopened and won again is occurrence 2.
  occurrence integer NOT NULL DEFAULT 1,
  happened_at timestamptz NOT NULL,
  value_minor bigint,
  currency text,
  -- The deal's title or the form's name, for the events table; a sign-up's page, for a website event.
  title text,
  page_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ad_conversion_events_once UNIQUE (conversion_id, source_ref, kind, occurrence)
);
CREATE INDEX ad_conversion_events_idx ON ad_conversion_events (conversion_id, happened_at DESC);
CREATE INDEX ad_conversion_events_contact_idx ON ad_conversion_events (contact_id) WHERE contact_id IS NOT NULL;

CREATE TABLE ad_conversion_sends (
  event_id text NOT NULL REFERENCES ad_conversion_events(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  state text NOT NULL CONSTRAINT ad_conversion_sends_state_check CHECK (state IN ('waiting', 'due', 'sent', 'not_sent', 'refused', 'failed')),
  -- 'gclid', 'wbraid', 'gbraid', 'fbc', 'li_fat_id', 'msclkid', 'address'.
  matched_by text[] NOT NULL DEFAULT '{}',
  -- not_sent: no_permission, not_named, no_click, too_old, before_start, destination_off, no_corrections, dropped.
  reason text,
  send_after timestamptz,
  sent_at timestamptz,
  -- The platform's (or Zernio's) words on a refusal or a drop, trimmed, never a token.
  platform_detail text,
  attempts integer NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, account_id)
);
CREATE INDEX ad_conversion_sends_due_idx ON ad_conversion_sends (account_id, send_after) WHERE state IN ('waiting', 'due');
