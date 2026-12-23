-- Sechura — 0027: admin and config surfaces (lane CFG).
--
-- * recurrence_rule.key: change sets name everything by key (PRD §7.3), so a
--   rule made through one carries a key. Rules made by the admin command
--   before this lane keep NULL (they are listed and archived by id).
-- * inbound_setting: workspace-level intake secrets the IO lane kept in the
--   environment — today the Mailgun webhook signing key — boxed with
--   APP_SECRET exactly as inbound_endpoint.secret_box is. The environment
--   value still works; a stored key wins.
-- * secret_access: one row per reveal or rotation of a secret (an outbound
--   destination's signing key, a webhook endpoint's secret, the Mailgun key,
--   a mailbox password). Append-only: a trigger refuses UPDATE and DELETE.
--
-- NULL trap (spine §2): every CHECK over a nullable column can never evaluate to NULL.

ALTER TABLE recurrence_rule ADD COLUMN key text
  CHECK (key IS NULL OR key ~ '^[a-z][a-z0-9_]{0,62}$');
CREATE UNIQUE INDEX recurrence_rule_key ON recurrence_rule (workspace_id, key) WHERE key IS NOT NULL;

CREATE TABLE inbound_setting (
  workspace_id        uuid PRIMARY KEY REFERENCES workspace(id),
  mailgun_key_box     text,
  updated_by          uuid NOT NULL REFERENCES principal(id),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE secret_access (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  actor_id      uuid NOT NULL REFERENCES principal(id),
  channel       text NOT NULL,
  -- reveal | rotate | set | create
  action        text NOT NULL CHECK (action IN ('reveal','rotate','set','create')),
  -- outbound_destination | outbound_master | webhook_endpoint | mailbox_password | mailgun_key
  subject_kind  text NOT NULL CHECK (subject_kind IN ('outbound_destination','outbound_master','webhook_endpoint','mailbox_password','mailgun_key')),
  -- The destination origin, or the endpoint's id; never the secret.
  subject       text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 300),
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX secret_access_ws_at ON secret_access (workspace_id, at DESC);

CREATE FUNCTION secret_access_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'secret_access is append-only';
END $$;
CREATE TRIGGER secret_access_append_only BEFORE UPDATE OR DELETE ON secret_access
  FOR EACH ROW EXECUTE FUNCTION secret_access_append_only();
