-- Sechura Work: 0055 (lane AU, C31, O-33): the audit log.
--
-- The audit log is one admin-only read service (lib/audit/read.ts) over the append-only records
-- Sechura already keeps: config proposals, approvals and revisions; record events; approval
-- requests and votes; sent effects; secret access; public links and their access log. This
-- migration adds the one table for what nothing recorded until now, and the indexes the reader's
-- keyset paging needs.
--
-- * security_event: sign-ins and their failures, sign-outs and revoked sessions, API keys,
--   people and agents added, deactivated or changed, identity providers, the break-glass
--   password, and the workspace switches (public links; AI and the portal when they exist; SCIM
--   and OAuth when those lanes land). One insert API writes it: lib/audit/security.ts.
--   - `kind` is `noun.past_tense_verb` (Admin's audit convention), so a filter by subject is a
--     prefix match. The CHECK is the shape only: the vocabulary lives in code, so a lane adds a
--     kind without a migration.
--   - `actor_id` is who did it; NULL when nobody was signed in (a refused sign-in).
--     `subject_id` is the person or agent it concerns; `subject_ref` names a non-principal
--     subject (a key id, a provider key). Neither ever holds a secret.
--   - `detail` is a small flat object chosen by the writer. Never content, never a secret.
--   - Append-only, as secret_access and public_link_access: a trigger refuses UPDATE, DELETE and
--     TRUNCATE, except the retention job, which inside its own transaction sets
--     `sechura.security_event_purge = 'on'` and may then delete rows older than 400 days (O-33).
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column can never evaluate to NULL.

CREATE TABLE security_event (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  kind          text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]{0,39}\.[a-z][a-z0-9_]{0,39}$'),
  actor_id      uuid REFERENCES principal(id),
  channel       text CHECK (channel IS NULL OR channel ~ '^[a-z][a-z0-9_]{0,19}$'),
  subject_id    uuid REFERENCES principal(id),
  subject_ref   text CHECK (subject_ref IS NULL OR char_length(subject_ref) BETWEEN 1 AND 200),
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb
                  CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 2048),
  ip            text CHECK (ip IS NULL OR length(ip) <= 64),
  user_agent    text CHECK (user_agent IS NULL OR length(user_agent) <= 300),
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_event_at_idx ON security_event (at, id);
CREATE INDEX security_event_subject_idx ON security_event (subject_id, at) WHERE subject_id IS NOT NULL;

CREATE FUNCTION security_event_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND TG_LEVEL = 'ROW'
     AND current_setting('sechura.security_event_purge', true) = 'on'
     AND OLD.at < now() - interval '400 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'security_event is append-only';
END $$;
CREATE TRIGGER security_event_no_change BEFORE UPDATE OR DELETE ON security_event
  FOR EACH ROW EXECUTE FUNCTION security_event_append_only();
CREATE TRIGGER security_event_no_truncate BEFORE TRUNCATE ON security_event
  FOR EACH STATEMENT EXECUTE FUNCTION security_event_append_only();

-- The reader pages every source newest first by (time, id); these keep each branch an index scan.
CREATE INDEX record_event_at_idx ON record_event (created_at, id);
CREATE INDEX approval_vote_at_idx ON approval_vote (created_at, id);
CREATE INDEX approval_at_idx ON approval (created_at, id);
CREATE INDEX effect_at_idx ON effect (created_at, id) WHERE state IN ('sent', 'succeeded', 'failed', 'uncertain');
CREATE INDEX config_approval_at_idx ON config_approval (decided_at);
CREATE INDEX config_revision_at_idx ON config_revision (applied_at);
CREATE INDEX public_link_revoked_idx ON public_link (revoked_at) WHERE revoked_at IS NOT NULL;
