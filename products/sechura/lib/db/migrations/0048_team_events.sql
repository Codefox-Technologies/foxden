-- Sechura Work, 0048: the Teams page's record of what was done to a team (lane PG, O-72).
--
-- Teams are people administration, not configuration: like a person's role or
-- deactivation they change through commands (lib/principals/commands.ts), not
-- change sets, and SCIM (Phase 6) drives the same commands. What a hand did is
-- kept here, append-only, as secret_access (0027/0028) and public_link_access
-- (0033) are: who, through which channel, what, and to whom.
--
--   created, renamed, archived, restored   the team itself (detail: names, never anything else)
--   member_added, member_removed           principal_id is the person
--
-- When AU's security_event (Phase 6) merges, these rows are one more source for
-- its reader, or move into it under `team.*` kinds; nothing else reads them yet.

CREATE TABLE team_event (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  team_id       uuid NOT NULL REFERENCES team(id),
  actor_id      uuid NOT NULL REFERENCES principal(id),
  channel       text NOT NULL,
  action        text NOT NULL CHECK (action IN ('created', 'renamed', 'archived', 'restored', 'member_added', 'member_removed')),
  principal_id  uuid REFERENCES principal(id),
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  at            timestamptz NOT NULL DEFAULT now(),
  -- A membership event names its person; a team event names nobody (NULL trap: both sides non-null).
  CHECK ((action IN ('member_added', 'member_removed')) = (principal_id IS NOT NULL))
);
CREATE INDEX team_event_team_at ON team_event (team_id, at DESC);

CREATE FUNCTION team_event_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'team_event is append-only';
END $$;
CREATE TRIGGER team_event_no_change BEFORE UPDATE OR DELETE ON team_event
  FOR EACH ROW EXECUTE FUNCTION team_event_append_only();
CREATE TRIGGER team_event_no_truncate BEFORE TRUNCATE ON team_event
  FOR EACH STATEMENT EXECUTE FUNCTION team_event_append_only();
