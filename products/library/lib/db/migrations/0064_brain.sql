-- Library, 0064: the brain's groundwork (build phase release 7, B1; docs/brain.md; ruling D4 of 6 Nov 2026). The
-- switches, the identity the brain acts as, and the run log. Self-contained and additive: five new tables, referencing
-- organisations, users and spaces, and one column on `organisations`; no row is rewritten.
--
-- 0. `organisations.brain_on_by_default`: whether a part of the brain with no switch of its own (below) is on.
--    **An upgrade switches nothing on** (ruling D4): every organisation already here is left NULL, which Library reads
--    as off, so an existing install, whoever runs it, stays as it was until an admin turns a part on. An organisation
--    made from here on starts true (a fresh install's among them): the brain is on, and every part can be switched
--    off. 0049 did the same for space types.
-- 1. `brain_settings`: an admin's switch for each capability, per organisation, with its cap per run (NULL: the
--    capability's own default, lib/brain/settings.ts) and its options (each capability reads its own keys; the
--    listener's folder and days a call waits). No row: `brain_on_by_default` decides. The capabilities are fixed
--    here; a later one is added by a migration that widens the CHECKs.
-- 2. `brain_space_settings`: a space's managers' switch for one capability in their space. No row means the
--    organisation's switch holds there. Switching the organisation off stops every space at once and keeps these rows.
-- 3. `brain_org_settings`: who the brain acts as, and how long its run log is kept. The identity is an agent
--    (`users.kind = 'agent'`, checked by the code, since a CHECK cannot read another table): one Codefox Admin
--    provisioned and an admin named here, or, on an install without Admin, one Library made itself, owned by an admin
--    (`made_here`; docs/access-model.md §5b).
-- 4. `brain_runs`: one row per run, ids and counts only, never text: what it read (version ids), what it spent (model
--    calls and the gateway's token counts; never a price, Library keeps no budget) and how it ended. Its id (`brn_`)
--    is the MCP session id on every write it makes, so one `revert_ai_session` undoes a run. A run is keyed by
--    capability and slot: a slot taken by a run that finished, or stopped, is never run again.
-- 5. `brain_items`: what a run made (a version, a proposal, a proposed page, a comment, a notice, a purge, a page
--    trashed), with a hash of what it said, so a capability can tell a suggestion it made before (and one a person
--    turned down) from a new one.

CREATE TABLE brain_settings (
  organisation_id  text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  capability       text NOT NULL CHECK (capability IN ('listen','followup','brief','garden')),
  enabled          boolean NOT NULL,
  run_cap          integer CHECK (run_cap IS NULL OR run_cap BETWEEN 1 AND 500),
  options          jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(options) = 'object'),
  updated_by       text,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, capability),
  FOREIGN KEY (organisation_id, updated_by) REFERENCES users (organisation_id, id)
);

CREATE TABLE brain_space_settings (
  organisation_id  text NOT NULL,
  space_id         text NOT NULL,
  capability       text NOT NULL CHECK (capability IN ('listen','followup','brief','garden')),
  enabled          boolean NOT NULL,
  updated_by       text NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, capability),
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, updated_by) REFERENCES users (organisation_id, id)
);

CREATE TABLE brain_org_settings (
  organisation_id   text PRIMARY KEY REFERENCES organisations (id) ON DELETE CASCADE,
  identity_user_id  text,
  made_here         boolean NOT NULL DEFAULT false,
  run_log_days      integer NOT NULL DEFAULT 90 CHECK (run_log_days BETWEEN 1 AND 3650),
  updated_by        text,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, identity_user_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, updated_by) REFERENCES users (organisation_id, id),
  -- Written for NULL on purpose: Library made an identity only when there is one.
  CONSTRAINT brain_org_made_here_names_one CHECK (NOT made_here OR identity_user_id IS NOT NULL)
);

CREATE TABLE brain_runs (
  id                text PRIMARY KEY,                                  -- brn_
  organisation_id   text NOT NULL,
  capability        text NOT NULL CHECK (capability IN ('listen','followup','brief','garden')),
  -- The space it worked in, when it was one; no foreign key, so the log outlives a space.
  space_id          text,
  slot              text NOT NULL CHECK (length(slot) BETWEEN 1 AND 300),
  actor_id          text NOT NULL,
  status            text NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','stopped','failed')),
  reason            text CHECK (reason IS NULL OR reason ~ '^[a-z][a-z0-9-]{0,79}$'),
  read_version_ids  text[] NOT NULL DEFAULT '{}',
  ai_calls          integer NOT NULL DEFAULT 0 CHECK (ai_calls >= 0),
  input_tokens      integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens     integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  made              integer NOT NULL DEFAULT 0 CHECK (made >= 0),
  started_at        timestamptz NOT NULL DEFAULT now(),
  finished_at       timestamptz,
  UNIQUE (organisation_id, id),
  UNIQUE (organisation_id, capability, slot),
  FOREIGN KEY (organisation_id, actor_id) REFERENCES users (organisation_id, id),
  -- Each side is true or false: status is never NULL.
  CONSTRAINT brain_runs_finished_when CHECK ((status = 'running') = (finished_at IS NULL))
);
CREATE INDEX brain_runs_recent_idx ON brain_runs (organisation_id, started_at DESC);

CREATE TABLE brain_items (
  id               text PRIMARY KEY,                                   -- bit_
  organisation_id  text NOT NULL,
  run_id           text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('version','proposal','page-proposal','comment','notice','purge','trash')),
  space_id         text,
  page_id          text,
  version_id       text,
  proposal_id      text,
  content_hash     text CHECK (content_hash IS NULL OR content_hash ~ '^[0-9a-f]{64}$'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, run_id) REFERENCES brain_runs (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX brain_items_run_idx ON brain_items (run_id);
CREATE INDEX brain_items_hash_idx ON brain_items (organisation_id, content_hash) WHERE content_hash IS NOT NULL;

-- An upgrade switches nothing on (ruling D4): every organisation already here stays NULL (off); a new one starts on.
ALTER TABLE organisations ADD COLUMN brain_on_by_default boolean;
ALTER TABLE organisations ALTER COLUMN brain_on_by_default SET DEFAULT true;
