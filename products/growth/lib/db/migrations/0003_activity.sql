-- Growth, 0003: the activity log. What happened, by whom, to what, and when: Settings' Activity log page reads it,
-- and Foxden Admin's one Activity log reads it a page at a time (`/api/admin/activity`).
--
-- Pampas' `audit_events` as it is: ids and an action key, never a body. `meta` carries ids, counts and level words
-- only, never a name or an address. `actor_type` is `user` (a person or an agent, by `actor_id`), or `system`.
--
-- Additive only. Never edit an applied migration; add a new file instead.

CREATE TABLE audit_events (
  id text PRIMARY KEY,
  actor_type text NOT NULL,
  actor_id text,
  action text NOT NULL,
  target_type text,
  target_id text,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_events_at_idx ON audit_events (at);
CREATE INDEX audit_events_action_at_idx ON audit_events (action, at);
