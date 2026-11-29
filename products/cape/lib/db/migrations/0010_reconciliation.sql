-- Cape Calls — 0010: the reconciler's lookup log and the takeover inventory.
-- `05` v3 RN-8/RN-9 (targeted lookups on a schedule), FX-6/FX-7 (inventory
-- before a new executor dispatches), `06` r2 ES-15–ES-18.
--
-- Neither table decides anything by itself. The lookup log is how the
-- reconciler knows which RN-8 step it has taken for a command (so a restart
-- neither repeats nor skips one) and what each lookup saw; the inventory row
-- is what a new executor saw before it reopened dispatch, or why it did not.

-- One row per targeted lookup (or per piece of evidence the reconciler
-- consulted). A lookup NEVER produces `never-executed`: absence is
-- `absent-now` (ES-5), anything else `execution-unknown`, and a found
-- resource is `effect-observed`. The CHECK is the cheapest place to make the
-- forbidden value unrepresentable.
CREATE TABLE reconciliation_lookups (
  id text PRIMARY KEY,
  command_id text NOT NULL REFERENCES commands(id) ON DELETE RESTRICT,
  executor_epoch integer NOT NULL,
  -- 'schedule' is an RN-8 step; 'inventory' a takeover inventory (FX-6), which
  -- runs "in between" and consumes no step.
  trigger text NOT NULL,
  step integer,
  lookup_kind text NOT NULL,
  result text NOT NULL,
  knowledge_state_produced text NOT NULL,
  outcome text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  looked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT reconciliation_lookups_trigger_check CHECK (trigger IN ('schedule', 'inventory')),
  CONSTRAINT reconciliation_lookups_step_check CHECK (
    (trigger = 'schedule' AND step IS NOT NULL AND step >= 0) OR (trigger = 'inventory' AND step IS NULL)
  ),
  CONSTRAINT reconciliation_lookups_result_check CHECK (
    result IN ('found', 'absent', 'present-unchanged', 'ambiguous', 'error', 'unsupported')
  ),
  CONSTRAINT reconciliation_lookups_knowledge_check CHECK (
    knowledge_state_produced IN ('absent-now', 'execution-unknown', 'effect-observed')
  ),
  CONSTRAINT reconciliation_lookups_outcome_check CHECK (
    outcome IN ('accepted', 'uncertain', 'unresolved', 'record-closed', 'record-open')
  )
);
-- A step is taken once per command, whoever takes it.
CREATE UNIQUE INDEX reconciliation_lookups_step_idx ON reconciliation_lookups (command_id, step) WHERE trigger = 'schedule';
CREATE INDEX reconciliation_lookups_command_idx ON reconciliation_lookups (command_id, looked_at);

-- FX-6 / FX-7: what a takeover inventory saw. `complete` is per resource kind
-- (OB-18's `kindsCovered`): a listing cut short by the page bound is recorded
-- incomplete, and nothing in this slice synthesises an absence from a listing
-- (OB-19), so incompleteness is reported rather than acted on.
CREATE TABLE executor_inventories (
  id text PRIMARY KEY,
  executor_epoch integer NOT NULL REFERENCES executor_leases(epoch) ON DELETE RESTRICT,
  outcome text NOT NULL DEFAULT 'running',
  failure_reason text,
  complete jsonb NOT NULL DEFAULT '{}'::jsonb,
  pages jsonb NOT NULL DEFAULT '{}'::jsonb,
  seen jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- OBS-8's cut, in this product's terms: the highest inbox row that existed
  -- when the inventory finished. Everything at or below it was applied before
  -- the in-flight commands were reconciled.
  inbox_cut bigint,
  commands_examined integer NOT NULL DEFAULT 0,
  commands_accepted integer NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  CONSTRAINT executor_inventories_outcome_check CHECK (outcome IN ('running', 'completed', 'failed')),
  CONSTRAINT executor_inventories_failure_has_reason CHECK (outcome <> 'failed' OR failure_reason IS NOT NULL),
  CONSTRAINT executor_inventories_finished CHECK (outcome = 'running' OR finished_at IS NOT NULL)
);
CREATE INDEX executor_inventories_epoch_idx ON executor_inventories (executor_epoch, started_at);
