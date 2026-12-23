-- Live updates over SSE (C18, PRD §10.6). The commit-safe dispatcher gives
-- every committed record_event a gapless delivery_seq per workspace, in an
-- order no later commit can overtake; app processes fan the deliveries out
-- to their subscribers, each event authorised per subscriber (lib/live).

-- Local vs origin identity (R8): local_txid (0001) is set by the inserting
-- transaction on THIS cluster and is the only value compared with this
-- cluster's snapshot. origin_* keep the source install's identity for audit.
-- Historical events (portable import, restore into a fresh cluster) never emit.
ALTER TABLE record_event
  ADD COLUMN historical     boolean NOT NULL DEFAULT false,
  ADD COLUMN origin_install text,
  ADD COLUMN origin_txid    xid8;

-- A dispatcher pass reads the window [frontier, horizon) through this.
CREATE INDEX record_event_live_idx ON record_event (workspace_id, local_txid) WHERE NOT historical;

-- One stream per workspace.
--   stream_incarnation  sealed into every cursor; every restore or rollback
--                       rotates it, so an older cursor gets `resync` (R3).
--   next_seq            the next delivery_seq to assign.
--   frontier            every live event with local_txid below this has been
--                       assigned by an earlier pass.
--   event_floor         events with id at or below this predate the current
--                       incarnation (a restore) and never emit.
CREATE TABLE live_stream (
  workspace_id        uuid PRIMARY KEY REFERENCES workspace(id) ON DELETE CASCADE,
  stream_incarnation  uuid NOT NULL,
  next_seq            bigint NOT NULL DEFAULT 1,
  frontier            xid8 NOT NULL DEFAULT '0',
  event_floor         bigint NOT NULL DEFAULT 0,
  rotated_at          timestamptz NOT NULL DEFAULT now()
);

-- The delivery mapping: committed by the dispatcher BEFORE anything is
-- emitted. record/board/kind are copied so fan-out needs no join. pass_mark is
-- random per pass and sealed into cursors, so a cursor naming a seq that a
-- restore reassigned is caught even if the incarnation was not rotated.
CREATE TABLE live_delivery (
  workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  delivery_seq  bigint NOT NULL,
  event_id      bigint NOT NULL REFERENCES record_event(id) ON DELETE CASCADE,
  record_id     uuid NOT NULL,
  board_id      uuid NOT NULL,
  kind          text NOT NULL,
  pass_mark     text NOT NULL,
  assigned_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, delivery_seq)
);
CREATE UNIQUE INDEX live_delivery_event_idx ON live_delivery (event_id);
CREATE INDEX live_delivery_assigned_idx ON live_delivery (workspace_id, assigned_at);

-- Existing workspaces start at the current horizon: history before this
-- migration is not replayed to anyone.
INSERT INTO live_stream (workspace_id, stream_incarnation, frontier)
SELECT id, gen_random_uuid(), pg_snapshot_xmin(pg_current_snapshot()) FROM workspace;

-- LISTEN/NOTIFY only wakes processes (§10.6); correctness never depends on it.
-- Any committed record_event insert (commands, conversion expansion, imports)
-- wakes the dispatcher; any change that can narrow what someone may read, or
-- end a session, wakes the per-process hubs to re-check their subscribers.
CREATE FUNCTION live_wake_dispatcher() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('sechura_live_wake', '');
  RETURN NULL;
END $$;
CREATE TRIGGER record_event_live_wake AFTER INSERT ON record_event
  FOR EACH STATEMENT EXECUTE FUNCTION live_wake_dispatcher();

CREATE FUNCTION live_wake_access() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('sechura_live_access', '');
  RETURN NULL;
END $$;
CREATE TRIGGER board_member_live_access AFTER UPDATE OR DELETE ON board_member
  FOR EACH STATEMENT EXECUTE FUNCTION live_wake_access();
CREATE TRIGGER board_live_access AFTER UPDATE ON board
  FOR EACH STATEMENT EXECUTE FUNCTION live_wake_access();
CREATE TRIGGER principal_live_access AFTER UPDATE ON principal
  FOR EACH STATEMENT EXECUTE FUNCTION live_wake_access();
CREATE TRIGGER team_member_live_access AFTER DELETE ON team_member
  FOR EACH STATEMENT EXECUTE FUNCTION live_wake_access();
CREATE TRIGGER session_live_access AFTER DELETE ON session
  FOR EACH STATEMENT EXECUTE FUNCTION live_wake_access();
