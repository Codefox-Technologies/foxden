CREATE TABLE inboxes (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  slug text NOT NULL UNIQUE CHECK (slug = lower(slug) AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE inbox_grants (
  inbox_id uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (inbox_id, user_id)
);
CREATE INDEX inbox_grants_user_idx ON inbox_grants(user_id);

CREATE TABLE contacts (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  email text,
  email_verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE channel_identities (
  id uuid PRIMARY KEY,
  inbox_id uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('web')),
  external_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (inbox_id, channel, external_id)
);
CREATE INDEX channel_identities_contact_idx ON channel_identities(contact_id);

CREATE TABLE conversations (
  id uuid PRIMARY KEY,
  inbox_id uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
  subject text NOT NULL,
  preview text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'waiting', 'resolved')),
  assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  waiting_since timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_inbox_updated_idx ON conversations(inbox_id, updated_at DESC, id DESC);
CREATE INDEX conversations_assignee_idx ON conversations(assignee_id);

CREATE TABLE visitor_sessions (
  id uuid PRIMARY KEY,
  inbox_id uuid NOT NULL REFERENCES inboxes(id) ON DELETE CASCADE,
  channel_identity_id uuid NOT NULL REFERENCES channel_identities(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  token_digest text NOT NULL UNIQUE CHECK (length(token_digest) = 64),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX visitor_sessions_conversation_idx ON visitor_sessions(conversation_id);

CREATE TABLE messages (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('incoming', 'outgoing', 'note')),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  author_name text NOT NULL,
  author_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  visitor_session_id uuid REFERENCES visitor_sessions(id) ON DELETE SET NULL,
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (kind = 'incoming' AND visitor_session_id IS NOT NULL AND author_user_id IS NULL)
    OR (kind IN ('outgoing', 'note') AND author_user_id IS NOT NULL AND visitor_session_id IS NULL)
  )
);
CREATE INDEX messages_conversation_page_idx ON messages(conversation_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX messages_visitor_request_idx
  ON messages(conversation_id, visitor_session_id, request_id)
  WHERE visitor_session_id IS NOT NULL;
CREATE UNIQUE INDEX messages_staff_request_idx
  ON messages(conversation_id, author_user_id, request_id)
  WHERE author_user_id IS NOT NULL;

CREATE TABLE audit_events (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_conversation_idx ON audit_events(conversation_id, created_at DESC);

INSERT INTO inboxes (id, name, slug)
VALUES ('00000000-0000-4000-8000-000000000001', 'General', 'general');
