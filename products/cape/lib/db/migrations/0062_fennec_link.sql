-- Cape Calls — 0062: the Fennec link (plan 06 P1, stage 9).
--
-- Every call of a client whose link is on goes to Fennec, Codefox's CRM, as the suite's signed `call.completed` event
-- (packages/shared contracts/events.ts), then `call.analyzed` when its transcript and summary land, and `call.deleted`
-- when retention removes it.
--
--  1. `fennec_links`: one row per client, off until an admin switches it on in Admin → Fennec. `enabled_at` bounds
--     what goes: only calls that ended after the link was (last) switched on, never the client's history. Nothing is
--     sent while CAPE_FENNEC_SECRET is unset, whatever the row says.
--  2. `fennec_deliveries`: the outbox's own record of each event — what was built (`body`, the exact bytes' source),
--     its idempotency key (`cape:<type>:<id>`, the one Fennec recomputes from the body), where it stands
--     (`pending` → `delivered` | `dead`), how many tries and the last answer. One `call.completed` per interaction,
--     ever (a unique index, not a convention). The POST itself is a `fennec.deliver` job on `job_outbox`, enqueued
--     in the same transaction as the row. `body` is personal data (the number, the note, a transcript): it is
--     cleared when Cape deletes the call's personal data.
--  3. `access_log`: a fetch by another product (Fennec playing a recording) has no Cape user — `user_id` may be
--     null when `app` names the product, and only then.

CREATE TABLE fennec_links (
  client_id text PRIMARY KEY REFERENCES clients(id) ON DELETE RESTRICT,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT false,
  org_id text NOT NULL,
  enabled_at timestamptz,
  updated_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Admin → Fennec's Test connection: the last answer, said on the screen.
  tested_at timestamptz,
  test_ok boolean,
  test_detail text,
  CONSTRAINT fennec_links_org_shape CHECK (org_id ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  CONSTRAINT fennec_links_enabled_at CHECK (NOT enabled OR enabled_at IS NOT NULL),
  CONSTRAINT fennec_links_test_detail_bounded CHECK (test_detail IS NULL OR char_length(test_detail) <= 200)
);

CREATE TABLE fennec_deliveries (
  id text PRIMARY KEY, -- fdl_
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  event_type text NOT NULL,
  -- The event's own `id`: the interaction for completed / deleted, the analysis (or transcript) for analyzed.
  event_id text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  -- Why it was sent (completed): 'wrap-up' | 'unanswered' | 'missed' | 'no-wrap-up'; null for the other two types.
  trigger text,
  body jsonb,
  state text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  -- The last answer: an HTTP status ('202', '400'), or 'timeout' | 'network' | 'link_off' | 'not_configured'.
  last_code text,
  job_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  attempted_at timestamptz,
  delivered_at timestamptz,
  dead_at timestamptz,
  CONSTRAINT fennec_deliveries_type CHECK (event_type IN ('call.completed', 'call.analyzed', 'call.deleted')),
  CONSTRAINT fennec_deliveries_state CHECK (state IN ('pending', 'delivered', 'dead')),
  CONSTRAINT fennec_deliveries_trigger CHECK (trigger IS NULL OR trigger IN ('wrap-up', 'unanswered', 'missed', 'no-wrap-up')),
  CONSTRAINT fennec_deliveries_key_shape CHECK (idempotency_key = 'cape:' || event_type || ':' || event_id),
  CONSTRAINT fennec_deliveries_code_bounded CHECK (last_code IS NULL OR char_length(last_code) <= 40)
);
CREATE UNIQUE INDEX fennec_deliveries_one_completed ON fennec_deliveries (interaction_id) WHERE event_type = 'call.completed';
CREATE INDEX fennec_deliveries_client_idx ON fennec_deliveries (client_id, created_at DESC);
CREATE INDEX fennec_deliveries_interaction_idx ON fennec_deliveries (interaction_id);

ALTER TABLE access_log ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE access_log ADD COLUMN app text;
ALTER TABLE access_log ADD CONSTRAINT access_log_actor CHECK (user_id IS NOT NULL OR app IS NOT NULL);
ALTER TABLE access_log ADD CONSTRAINT access_log_app_known CHECK (app IS NULL OR app IN ('fennec'));
