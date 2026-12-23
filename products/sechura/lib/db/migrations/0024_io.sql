-- Sechura Work — 0024: inbound + outbound (PRD C22 local half, §8.8, §12, §9.4 retention). Lane IO.
--
-- Inbound:  inbound_endpoint (a webhook endpoint or a mailbox; its secret boxed at rest),
--           inbound_event (validated, deduplicated, retained 30 days for replay),
--           mailbox_cursor (IMAP: UIDVALIDITY + last UID, advanced in the event's transaction),
--           mailgun_token (the Mailgun webhook token cache: a token is accepted once).
-- Outbound: email_template (send_email), webhook_signing_secret (one per workspace; call_webhook
--           signs with it), email_resend (the one-click resend of an uncertain email effect).
--
-- NULL trap (spine §2): every CHECK over a nullable column can never evaluate to NULL.

CREATE TABLE inbound_endpoint (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  kind          text NOT NULL CHECK (kind IN ('webhook','mailbox')),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  -- webhook: the Standard Webhooks secret (whsec_…); mailbox over IMAP: the account password.
  -- Boxed with APP_SECRET (lib/inbound/endpoints.ts); never returned after creation.
  secret_box    text,
  -- mailbox over IMAP: {host, port, secure, user}. webhook: {}.
  config        jsonb NOT NULL DEFAULT '{}',
  created_by    uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  disabled_at   timestamptz,
  UNIQUE (workspace_id, kind, key),
  CONSTRAINT inbound_endpoint_webhook_secret CHECK (kind <> 'webhook' OR secret_box IS NOT NULL)
);

CREATE TABLE inbound_event (
  id                uuid PRIMARY KEY,
  workspace_id      uuid NOT NULL REFERENCES workspace(id),
  endpoint_id       uuid REFERENCES inbound_endpoint(id),
  source            text NOT NULL CHECK (source IN ('suite','webhook','email')),
  channel           text NOT NULL,          -- the endpoint or mailbox key
  external_id       text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 1000),
  correlation       text[] NOT NULL DEFAULT '{}',
  payload           jsonb NOT NULL,
  contract_version  integer NOT NULL CHECK (contract_version >= 1),
  received_at       timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  UNIQUE (workspace_id, source, external_id)
);
CREATE INDEX inbound_event_expiry_idx ON inbound_event (expires_at);
CREATE INDEX inbound_event_endpoint_idx ON inbound_event (endpoint_id, received_at DESC);

CREATE TABLE mailbox_cursor (
  endpoint_id   uuid PRIMARY KEY REFERENCES inbound_endpoint(id),
  uid_validity  text NOT NULL,
  last_uid      bigint NOT NULL CHECK (last_uid >= 0),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- A Mailgun signature covers (timestamp, token) only; a token seen once is never accepted again.
-- Kept past the timestamp window (a token outside the window is refused anyway), then purged.
CREATE TABLE mailgun_token (
  token       text PRIMARY KEY CHECK (length(token) BETWEEN 1 AND 200),
  seen_at     timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX mailgun_token_expiry_idx ON mailgun_token (expires_at);

CREATE TABLE email_template (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  subject       text NOT NULL CHECK (length(subject) BETWEEN 1 AND 500),
  body          text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  created_by    uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  archived_at   timestamptz,
  UNIQUE (workspace_id, key)
);

CREATE TABLE webhook_signing_secret (
  workspace_id  uuid PRIMARY KEY REFERENCES workspace(id),
  secret_box    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- One row per resend of an uncertain email effect (§8.8 "one-click resend"). The send is at most
-- once too: `sending` is committed before SMTP, the outcome after; a worker that dies in between
-- leaves `sending`, which its retry turns `uncertain` (never a second automatic send).
CREATE TABLE email_resend (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  effect_id     text NOT NULL REFERENCES effect(id),
  requested_by  uuid NOT NULL REFERENCES principal(id),
  state         text NOT NULL CHECK (state IN ('pending','sending','sent','failed','uncertain')),
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
-- At most one resend in flight per effect.
CREATE UNIQUE INDEX email_resend_open_uq ON email_resend (effect_id) WHERE state IN ('pending','sending');
