-- Sechura Work: 0054, SCIM 2.0 for standalone installs (C31, decision O-32, lane SM), and the
-- People page's last sign-in (O-52, at the end).
--
-- SCIM is the directory's channel, `scim`. Its tables are SCIM's own: the core principal and team
-- tables gain no columns, and what SCIM made is recorded beside them, so SCIM only ever undoes what
-- it did (Codefox Admin's directory-sync rule).
--
-- * scim_token: bearer tokens an admin mints in the app. Only sha256 of the plaintext is stored
--   (shown once). Revoked, never deleted. Workspace-level: the token is the directory's, not the
--   minting admin's, so it outlives that admin (as Admin's directory connection outlives whoever
--   connected it); `created_by` records who minted it.
-- * scim_user: SCIM's binding to a MEMBER principal (never a guest, client, agent or automation).
--   `created_by_scim` tells a member SCIM created from one it adopted by address. `deactivated_at`
--   is the instant of SCIM's own deactivation: a deactivation is SCIM's exactly while
--   principal.deactivated_at equals it, so a hand's later change of state is never undone by SCIM.
--   `deleted_at`: DELETE /Users/{id} deactivates and hides the member from SCIM (404 from then on);
--   the principal row stays.
-- * scim_group: a team SCIM created (a hand-made team is never visible to SCIM). DELETE archives the
--   team and hides it.
-- * scim_team_member: memberships SCIM added. It references team_member, so a hand removing the
--   membership removes the mark with it, and a hand re-adding it makes it a hand's.
-- * scim_event: every SCIM operation and every token mint and revoke. security_event-shaped
--   (lane AU), append-only, kept 400 days: the retention job alone may delete older rows.
--
-- NULL trap (spine §2): every CHECK over a nullable column is written so it cannot be NULL.

CREATE TABLE scim_token (
  id             uuid PRIMARY KEY,
  workspace_id   uuid NOT NULL REFERENCES workspace(id),
  label          text NOT NULL CHECK (length(label) BETWEEN 1 AND 100),
  prefix         text NOT NULL,
  digest_sha256  text NOT NULL UNIQUE,
  created_by     uuid NOT NULL REFERENCES principal(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz,
  revoked_at     timestamptz,
  revoked_by     uuid REFERENCES principal(id),
  CONSTRAINT scim_token_revoker CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE INDEX scim_token_workspace_idx ON scim_token (workspace_id, created_at DESC);

CREATE TABLE scim_user (
  principal_id     uuid PRIMARY KEY REFERENCES principal(id),
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  user_name        text NOT NULL CHECK (length(user_name) BETWEEN 1 AND 256),
  external_id      text CHECK (external_id IS NULL OR length(external_id) BETWEEN 1 AND 256),
  given_name       text,
  family_name      text,
  formatted_name   text,
  display_name     text,
  created_by_scim  boolean NOT NULL,
  deactivated_at   timestamptz,
  deleted_at       timestamptz,
  bound_at         timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX scim_user_name_uq ON scim_user (workspace_id, lower(user_name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX scim_user_external_uq ON scim_user (workspace_id, external_id) WHERE external_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE scim_group (
  team_id       uuid PRIMARY KEY REFERENCES team(id),
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  external_id   text CHECK (external_id IS NULL OR length(external_id) BETWEEN 1 AND 256),
  deleted_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX scim_group_external_uq ON scim_group (workspace_id, external_id) WHERE external_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE scim_team_member (
  team_id       uuid NOT NULL,
  principal_id  uuid NOT NULL,
  added_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, principal_id),
  FOREIGN KEY (team_id, principal_id) REFERENCES team_member (team_id, principal_id) ON DELETE CASCADE
);

CREATE TABLE scim_event (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  at            timestamptz NOT NULL DEFAULT now(),
  channel       text NOT NULL CHECK (channel IN ('scim','ui')),
  token_id      uuid REFERENCES scim_token(id),
  actor_id      uuid REFERENCES principal(id),
  action        text NOT NULL CHECK (action ~ '^[a-z]+\.[a-z_]+$'),
  outcome       text NOT NULL CHECK (outcome IN ('ok','kept','refused')),
  reason        text,
  target_type   text CHECK (target_type IS NULL OR target_type IN ('user','group','token')),
  target_id     uuid,
  detail        jsonb NOT NULL DEFAULT '{}',
  ip            text,
  -- A scim row names its token; a ui row names the admin who acted.
  CONSTRAINT scim_event_who CHECK (CASE WHEN channel = 'scim' THEN token_id IS NOT NULL ELSE actor_id IS NOT NULL END)
);
CREATE INDEX scim_event_workspace_at_idx ON scim_event (workspace_id, at DESC);
CREATE INDEX scim_event_at_idx ON scim_event (at);

CREATE FUNCTION scim_event_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND TG_LEVEL = 'ROW'
     AND current_setting('sechura.scim_event_purge', true) = 'on'
     AND OLD.at < now() - interval '400 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'scim_event is append-only';
END $$;
CREATE TRIGGER scim_event_append_only BEFORE UPDATE OR DELETE ON scim_event
  FOR EACH ROW EXECUTE FUNCTION scim_event_append_only();
CREATE TRIGGER scim_event_no_truncate BEFORE TRUNCATE ON scim_event
  FOR EACH STATEMENT EXECUTE FUNCTION scim_event_append_only();

-- O-52, the People page: when each person last signed in. Stamped by createSession (every
-- interactive sign-in); NULL for someone who never has. Backfilled from the sessions still held.
ALTER TABLE principal ADD COLUMN last_signed_in_at timestamptz;
UPDATE principal p SET last_signed_in_at = s.at
  FROM (SELECT principal_id, max(authed_at) AS at FROM session GROUP BY principal_id) s
  WHERE s.principal_id = p.id;
CREATE INDEX principal_people_idx ON principal (workspace_id, created_at, id) WHERE kind IN ('member','guest');
