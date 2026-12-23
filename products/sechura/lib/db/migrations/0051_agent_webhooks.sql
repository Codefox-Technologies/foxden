-- Sechura Work, 0051: agents as assignable principals (Phase 5 lane AG; PRD §3, §9.6, §10.1 to
-- §10.3; O-24; access-model §5b).
--
--   agent_webhook             one per agent: where its assignment changes are POSTed, and the
--                             secret they are signed with (boxed with APP_SECRET, shown once when
--                             created or rotated). Set by an admin in the app only: a credential,
--                             forbidden to machines (§9.3), never a change-set operation.
--   agent_webhook_delivery    one row per (agent, record event) worth telling it about: the
--                             outbox job's state and the admin's "recent deliveries". Metadata only
--                             (ids, field ids, status codes); never a payload, a value or a title.
--                             The body is built when it is sent, as the agent, so a retry never
--                             carries what the agent could no longer read. Kept 30 days.
--   secret_access             the audit of secrets gains `agent_webhook` (create, rotate).
--
-- After the Phase 4 roles (0039, lane PJ) wl_app gets these through its default privileges and
-- wl_portal nothing: no GRANT here.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written so it can never
-- evaluate to NULL.

CREATE TABLE agent_webhook (
  agent_id      uuid PRIMARY KEY REFERENCES principal(id),
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  url           text NOT NULL CHECK (char_length(url) BETWEEN 8 AND 2000),
  secret_box    text NOT NULL,
  enabled       boolean NOT NULL DEFAULT true,
  created_by    uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid NOT NULL REFERENCES principal(id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  rotated_at    timestamptz
);
CREATE INDEX agent_webhook_ws ON agent_webhook (workspace_id);

CREATE TABLE agent_webhook_delivery (
  -- The delivery id is the receiver's dedupe key: webhook-id, Idempotency-Key and the body's id.
  id              uuid PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspace(id),
  agent_id        uuid NOT NULL REFERENCES principal(id),
  record_id       uuid NOT NULL,
  event_id        bigint NOT NULL,
  event_kind      text NOT NULL CHECK (event_kind ~ '^[a-z_]{1,40}$'),
  action          text NOT NULL CHECK (action IN ('assigned', 'unassigned', 'changed')),
  -- Person fields naming the agent before and after the event, and the fields it changed (ids).
  before_fields   uuid[] NOT NULL DEFAULT '{}',
  after_fields    uuid[] NOT NULL DEFAULT '{}',
  changed_fields  uuid[] NOT NULL DEFAULT '{}',
  -- Record attributes the event changed: title, board, archived.
  changed_attrs   text[] NOT NULL DEFAULT '{}'
    CHECK (changed_attrs <@ ARRAY['title', 'board', 'archived']::text[]),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'skipped')),
  -- Why it was skipped or failed: a code (lib/agents/contract.ts), never text from a receiver.
  reason          text CHECK (reason IS NULL OR reason ~ '^[a-z_]{1,40}$'),
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_status     integer CHECK (last_status IS NULL OR last_status BETWEEN 100 AND 599),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  CONSTRAINT agent_webhook_delivery_once UNIQUE (agent_id, event_id),
  CONSTRAINT agent_webhook_delivery_sent CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
CREATE INDEX agent_webhook_delivery_agent ON agent_webhook_delivery (agent_id, created_at DESC);
-- "Was this agent ever told about this record?" (an unassignment it can no longer read).
CREATE INDEX agent_webhook_delivery_told ON agent_webhook_delivery (agent_id, record_id) WHERE status = 'sent';
CREATE INDEX agent_webhook_delivery_age ON agent_webhook_delivery (created_at);

ALTER TABLE secret_access DROP CONSTRAINT secret_access_subject_kind_check;
ALTER TABLE secret_access ADD CONSTRAINT secret_access_subject_kind_check
  CHECK (subject_kind IN ('outbound_destination', 'outbound_master', 'webhook_endpoint', 'mailbox_password', 'mailgun_key', 'agent_webhook'));
