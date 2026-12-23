-- Growth, 0006: the audience. The people a company mails (contacts, never "members": members are the staff who sign
-- in), what each can subscribe to (topics), what each agreed to and when (consent_events, append-only, and the state
-- derived from it in subscriptions), and the addresses that must never be mailed (suppressions).
--
-- The rules over these tables are written once, in lib/audience/: a screen's action and a tool both call them. Only
-- lib/audience/consent.ts writes consent_events and subscriptions, in the same transaction, so the state is always a
-- replay of the events.
--
-- Additive only. Never edit an applied migration; add a new file instead.

-- Search over a contact's address, name and company, as a trigram index (Fennec's 0055 installs it the same way).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE contacts (
  id text PRIMARY KEY,
  -- As the person gave it; `normalized_email` (trimmed, lower case) is the identity an import matches on.
  email text NOT NULL,
  normalized_email text NOT NULL CONSTRAINT contacts_normalized_email_key UNIQUE,
  first_name text,
  last_name text,
  company text,
  -- Anything else a list carried, as text: { "City": "Leeds", "Plan": "Pro" }.
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  tags text[] NOT NULL DEFAULT '{}',
  -- How the contact arrived: added by a member or an agent, an import (`source_detail` is its id), a subscribe form,
  -- or Fennec.
  source text NOT NULL CONSTRAINT contacts_source_check CHECK (source IN ('added', 'import', 'form', 'fennec')),
  source_detail text,
  -- Set when the contact mirrors one in Fennec (the link arrives in a later release).
  fennec_contact_id text,
  managed_by text NOT NULL DEFAULT 'growth' CONSTRAINT contacts_managed_by_check CHECK (managed_by IN ('growth', 'fennec')),
  -- What the list's search box reads, kept by Postgres itself.
  search_text text GENERATED ALWAYS AS (
    lower(email || ' ' || coalesce(first_name, '') || ' ' || coalesce(last_name, '') || ' ' || coalesce(company, ''))
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);

-- The list's sorts, each a keyset (value, id), over the live contacts and over the archived ones. The address sort
-- reads the unique index above.
CREATE INDEX contacts_created_idx ON contacts (created_at DESC, id DESC) WHERE archived_at IS NULL;
CREATE INDEX contacts_updated_idx ON contacts (updated_at DESC, id DESC) WHERE archived_at IS NULL;
CREATE INDEX contacts_archived_idx ON contacts (archived_at DESC, id DESC) WHERE archived_at IS NOT NULL;
CREATE INDEX contacts_search_trgm_idx ON contacts USING gin (search_text gin_trgm_ops);
CREATE INDEX contacts_tags_idx ON contacts USING gin (tags);

-- What a contact can subscribe to. `audience_rule` decides who a mail on the topic may reach:
--   subscribed        only contacts who subscribed with their consent (the default);
--   customers         those, and contacts subscribed as existing customers;
--   not_unsubscribed  every contact who has not unsubscribed from it.
CREATE TABLE topics (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text,
  audience_rule text NOT NULL DEFAULT 'subscribed'
    CONSTRAINT topics_audience_rule_check CHECK (audience_rule IN ('subscribed', 'customers', 'not_unsubscribed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE UNIQUE INDEX topics_live_name_key ON topics (lower(name)) WHERE archived_at IS NULL;

-- Every install starts with one topic, as a place for its first list to land. A starter, renamed or archived freely.
INSERT INTO topics (id, name, description) VALUES ('top_newsletter', 'Newsletter', 'News from us, now and then.');

-- What each contact agreed to, or withdrew, and how we know: append-only. `seq` is the order of record, which a
-- replay follows. `basis` is why mail is allowed; `source` is who or what recorded it (a member on a screen, an agent,
-- an import, a subscribe form, Fennec, or the contact themselves); `evidence` is the wording shown, where, and the
-- import it came from; `actor_id` the member or agent behind it.
CREATE TABLE consent_events (
  id text PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  topic_id text NOT NULL REFERENCES topics(id),
  kind text NOT NULL CONSTRAINT consent_events_kind_check CHECK (kind IN ('subscribed', 'unsubscribed', 'confirmed', 'pending')),
  basis text NOT NULL CONSTRAINT consent_events_basis_check CHECK (basis IN ('consent', 'customer', 'legitimate_interest', 'unknown')),
  source text NOT NULL CONSTRAINT consent_events_source_check CHECK (source IN ('member', 'agent', 'import', 'form', 'fennec', 'contact')),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_id text REFERENCES users(id) ON DELETE SET NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consent_events_contact_idx ON consent_events (contact_id, seq);
-- "Who unsubscribed last week": a topic's events of one kind, by time.
CREATE INDEX consent_events_topic_kind_at_idx ON consent_events (topic_id, kind, at);

-- The current state per contact and topic: the last event's, kept by the one writer in the event's transaction.
CREATE TABLE subscriptions (
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  topic_id text NOT NULL REFERENCES topics(id),
  state text NOT NULL CONSTRAINT subscriptions_state_check CHECK (state IN ('subscribed', 'unsubscribed', 'pending')),
  basis text NOT NULL CONSTRAINT subscriptions_basis_check CHECK (basis IN ('consent', 'customer', 'legitimate_interest', 'unknown')),
  -- The event this row was last derived from, and its time.
  event_id text NOT NULL,
  since timestamptz NOT NULL,
  PRIMARY KEY (contact_id, topic_id)
);
CREATE INDEX subscriptions_topic_state_idx ON subscriptions (topic_id, state, contact_id);

-- The do-not-mail list. A live row (no `removed_at`) means the address is never mailed, whatever its subscriptions
-- say. Kept by address, not by contact, so it outlives an erased contact and catches the address in a later import.
CREATE TABLE suppressions (
  normalized_email text PRIMARY KEY,
  reason text NOT NULL CONSTRAINT suppressions_reason_check CHECK (reason IN ('unsubscribed', 'bounced', 'complained', 'manual', 'fennec')),
  -- Who or what put it there: a member, an agent, an import, an erase, the mail provider, Fennec.
  source text NOT NULL CONSTRAINT suppressions_source_check CHECK (source IN ('member', 'agent', 'import', 'erase', 'provider', 'fennec')),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  removed_at timestamptz,
  removed_by text REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX suppressions_live_idx ON suppressions (created_at DESC, normalized_email DESC) WHERE removed_at IS NULL;
CREATE INDEX suppressions_search_trgm_idx ON suppressions USING gin (normalized_email gin_trgm_ops);
