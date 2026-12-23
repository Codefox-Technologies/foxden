-- Lane PL: public read-only view links and embeds (gap 10; BUILD.md ruling 20).
--
-- A public link lets anyone holding its token read ONE saved, shared view of
-- one board, through the same access seams as everyone else, as the weakest
-- reader there is (lib/public). Off workspace-wide until an admin turns it on.
--
-- * The token is never stored in clear: `token_hash` (sha256) finds the link,
--   `token_box` (sealed with APP_SECRET) lets a sharer copy the URL again.
-- * The link follows the saved view, but only the definition someone allowed
--   to share it confirmed (`definition_hash`): any later change to the view's
--   filter, sort, grouping or columns pauses the link until a sharer confirms
--   again (lib/public/links.ts).
-- * A password-protected link can't be embedded (a framed page can't keep the
--   unlock cookie): the CHECK keeps the two apart.
-- * Wrong passwords count on the row under a row lock (as break-glass does),
--   so parallel guesses can't overshoot the lockout.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written
-- so it can never evaluate to NULL.

ALTER TABLE workspace ADD COLUMN public_links_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE public_link (
  id                uuid PRIMARY KEY,
  workspace_id      uuid NOT NULL REFERENCES workspace(id),
  board_id          uuid NOT NULL REFERENCES board(id),
  view_id           uuid NOT NULL REFERENCES board_view(id),
  token_hash        bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  token_box         text NOT NULL,
  created_by        uuid NOT NULL REFERENCES principal(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz CHECK (expires_at IS NULL OR expires_at > created_at),
  password_hash     text,
  password_version  integer NOT NULL DEFAULT 0 CHECK (password_version >= 0),
  failed_attempts   integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until      timestamptz,
  allow_search      boolean NOT NULL DEFAULT false,
  embed_origins     text[] NOT NULL DEFAULT '{}',
  definition_hash   text NOT NULL CHECK (definition_hash ~ '^[0-9a-f]{64}$'),
  confirmed_by      uuid NOT NULL REFERENCES principal(id),
  confirmed_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at        timestamptz,
  revoked_by        uuid REFERENCES principal(id),
  CONSTRAINT public_link_embed_no_password CHECK (password_hash IS NULL OR cardinality(embed_origins) = 0),
  CONSTRAINT public_link_revoked_by CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  CONSTRAINT public_link_embed_cap CHECK (cardinality(embed_origins) <= 10)
);
-- One live link per view; revoking keeps the row (the access log points at it).
CREATE UNIQUE INDEX public_link_live_idx ON public_link (view_id) WHERE revoked_at IS NULL;
CREATE INDEX public_link_ws_idx ON public_link (workspace_id, created_at DESC);

-- Every access to a link, whatever the outcome. Append-only (as secret_access).
CREATE TABLE public_link_access (
  id            bigserial PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  link_id       uuid NOT NULL REFERENCES public_link(id),
  at            timestamptz NOT NULL DEFAULT now(),
  outcome       text NOT NULL CHECK (outcome IN (
                  'view', 'card', 'search', 'embed',
                  'password_ok', 'password_wrong', 'password_locked', 'password_needed',
                  'paused', 'rate_limited', 'unavailable')),
  record_number integer,
  ip            text CHECK (ip IS NULL OR length(ip) <= 64),
  user_agent    text CHECK (user_agent IS NULL OR length(user_agent) <= 300)
);
CREATE INDEX public_link_access_link_idx ON public_link_access (link_id, at DESC);

CREATE FUNCTION public_link_access_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'public_link_access is append-only';
END $$;
CREATE TRIGGER public_link_access_no_change BEFORE UPDATE OR DELETE ON public_link_access
  FOR EACH ROW EXECUTE FUNCTION public_link_access_append_only();
CREATE TRIGGER public_link_access_no_truncate BEFORE TRUNCATE ON public_link_access
  FOR EACH STATEMENT EXECUTE FUNCTION public_link_access_append_only();
