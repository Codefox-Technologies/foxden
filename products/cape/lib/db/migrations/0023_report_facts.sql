-- Cape Calls — 0023: the facts Reports and caller history are built on
-- (plan 02 P0, stage 2a; `02` v4 §0.5, §3.2, §4.7, §4.9 MW-2, §10.1 PD-4, §11.4).
--
-- Additive: columns, constraints and indexes, each backfilled from what the
-- rows and the event log already say. Nothing is invented: where the log never
-- recorded a fact (an abandoned wait before this migration), the row says
-- `unknown`.
--
--  1. `interactions.number_id` — the entry point (§0.5: "the interaction's
--     client is fixed at creation from the number"). Until now the line lived
--     only in event JSON. A composite key, so the number is always one of the
--     interaction's own client's (FX-18).
--  2. `queues.sl_threshold_seconds` (T) and `short_abandon_seconds` (S), §4.7's
--     Service group. T = 20 s (founder decision D5, 8 Oct 2026, editable per
--     queue), S = 5 s (`03` §12.1).
--  3. `queue_visits`: T and S stamped at entry (CV-2: a visit is measured under
--     the configuration in force when it entered), the wait, and what the wait
--     is worth (MP-5): `observed` — both ends on our own clock; `bounded` — an
--     upper bound (an abandon is timed to when its hang-up reached us, CL-3;
--     an answer the engine found without a callback came before it looked);
--     `unknown` — no wait at all, never a guessed one. Exit reasons gain
--     `rejected-empty` (MW-2: nobody logged in is a visit that is refused).
--  4. `caller_numbers`: the interaction's tenant, client and start, so a lookup
--     never leaves one client (§2.2), and `number_key`, PD-4's keyed hash
--     (HMAC-SHA256 under an HKDF key from APP_SECRET, `lib/calls/number-key.ts`).
--     SQL cannot read APP_SECRET: the worker fills missing keys at boot, and
--     `scripts/caller-number-keys.ts` re-keys after a rotation. Class gains
--     `unrecognised` (something that is neither a number nor hidden).

-- 1. The entry point.
ALTER TABLE numbers ADD CONSTRAINT numbers_id_scope_key UNIQUE (id, tenant_id, client_id);
ALTER TABLE interactions ADD COLUMN number_id text;
ALTER TABLE interactions ADD CONSTRAINT interactions_number_in_scope_fk FOREIGN KEY (number_id, tenant_id, client_id)
  REFERENCES numbers (id, tenant_id, client_id) ON DELETE RESTRICT;
-- The first plan or outage-import event names the line (`numberIdOf`, lib/engine/voicemail.ts).
-- A number of another client is not attributed: it stays NULL.
UPDATE interactions i SET number_id = n.id
FROM (SELECT DISTINCT ON (interaction_id) interaction_id, payload->>'numberId' AS number_id FROM call_events
      WHERE type IN ('inbound.plan_committed', 'voicemail.outage_imported') AND interaction_id IS NOT NULL
      ORDER BY interaction_id, log_position) e
JOIN numbers n ON n.id = e.number_id
WHERE i.id = e.interaction_id AND n.tenant_id = i.tenant_id AND n.client_id = i.client_id;
CREATE INDEX interactions_number_idx ON interactions (client_id, number_id, started_at);

-- 2. Service thresholds per queue.
ALTER TABLE queues ADD COLUMN sl_threshold_seconds integer NOT NULL DEFAULT 20;
ALTER TABLE queues ADD COLUMN short_abandon_seconds integer NOT NULL DEFAULT 5;
ALTER TABLE queues ADD CONSTRAINT queues_sl_threshold_bounds CHECK (sl_threshold_seconds BETWEEN 5 AND 600);
ALTER TABLE queues ADD CONSTRAINT queues_short_abandon_bounds CHECK (short_abandon_seconds BETWEEN 0 AND 60);

-- 3. Visits.
ALTER TABLE queue_visits ADD COLUMN sl_threshold_seconds integer;
ALTER TABLE queue_visits ADD COLUMN short_abandon_seconds integer;
ALTER TABLE queue_visits ADD COLUMN wait_ms bigint;
ALTER TABLE queue_visits ADD COLUMN wait_completeness text;
-- Thresholds from the visit's queue; a visit from before 0012 has none, and takes its client's default queue.
UPDATE queue_visits v SET sl_threshold_seconds = COALESCE(q.sl_threshold_seconds, 20), short_abandon_seconds = COALESCE(q.short_abandon_seconds, 5)
FROM queue_visits v2 LEFT JOIN queues q ON q.id = COALESCE(v2.queue_id,
  (SELECT d.id FROM queues d WHERE d.client_id = v2.client_id AND d.is_default))
WHERE v2.id = v.id;
-- Waits the log recorded: `queue.left.waitMs`, written for answered and timed-out exits.
-- An answer the log does not tie to an observation was found by the engine (a sweep, a read): an upper bound.
UPDATE queue_visits v SET wait_ms = GREATEST(0, round((e.payload->>'waitMs')::numeric))::bigint,
  wait_completeness = CASE WHEN v.exit_reason = 'answered' AND e.caused_by_observation_id IS NULL THEN 'bounded' ELSE 'observed' END
FROM (SELECT DISTINCT ON (payload->>'visitId') payload, caused_by_observation_id FROM call_events
      WHERE type = 'queue.left' AND payload ? 'visitId' ORDER BY payload->>'visitId', log_position) e
WHERE e.payload->>'visitId' = v.id AND v.state = 'left' AND v.exit_reason IN ('answered', 'timed-out')
  AND jsonb_typeof(e.payload->'waitMs') = 'number';
UPDATE queue_visits SET wait_completeness = 'unknown' WHERE state = 'left' AND wait_completeness IS NULL;
ALTER TABLE queue_visits ALTER COLUMN sl_threshold_seconds SET NOT NULL;
ALTER TABLE queue_visits ALTER COLUMN short_abandon_seconds SET NOT NULL;
ALTER TABLE queue_visits ADD CONSTRAINT queue_visits_thresholds_bounds
  CHECK (sl_threshold_seconds BETWEEN 5 AND 600 AND short_abandon_seconds BETWEEN 0 AND 60);
ALTER TABLE queue_visits ADD CONSTRAINT queue_visits_wait_completeness_check
  CHECK (wait_completeness IS NULL OR wait_completeness IN ('observed', 'bounded', 'unknown'));
-- Explicit IS [NOT] NULL on both sides: a CHECK that evaluates to NULL passes.
ALTER TABLE queue_visits ADD CONSTRAINT queue_visits_left_has_wait CHECK ((state = 'left') = (wait_completeness IS NOT NULL));
ALTER TABLE queue_visits ADD CONSTRAINT queue_visits_unknown_has_no_wait
  CHECK ((wait_completeness IS NULL OR wait_completeness = 'unknown') = (wait_ms IS NULL));
ALTER TABLE queue_visits ADD CONSTRAINT queue_visits_wait_nonnegative CHECK (wait_ms IS NULL OR wait_ms >= 0);
ALTER TABLE queue_visits DROP CONSTRAINT queue_visits_exit_reason_check;
ALTER TABLE queue_visits ADD CONSTRAINT queue_visits_exit_reason_check CHECK (
  exit_reason IS NULL OR exit_reason IN ('answered', 'timed-out', 'abandoned', 'unknown', 'rejected-empty'));
CREATE INDEX queue_visits_left_idx ON queue_visits (client_id, exited_at) WHERE state = 'left';

-- 4. Caller numbers.
ALTER TABLE caller_numbers ADD COLUMN tenant_id text;
ALTER TABLE caller_numbers ADD COLUMN client_id text;
ALTER TABLE caller_numbers ADD COLUMN started_at timestamptz;
ALTER TABLE caller_numbers ADD COLUMN number_key bytea;
UPDATE caller_numbers c SET tenant_id = i.tenant_id, client_id = i.client_id, started_at = i.started_at
FROM interactions i WHERE i.id = c.interaction_id;
ALTER TABLE caller_numbers ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE caller_numbers ALTER COLUMN client_id SET NOT NULL;
ALTER TABLE caller_numbers ALTER COLUMN started_at SET NOT NULL;
ALTER TABLE caller_numbers ADD CONSTRAINT caller_numbers_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
  REFERENCES interactions (id, tenant_id, client_id) ON DELETE CASCADE;
ALTER TABLE caller_numbers DROP CONSTRAINT caller_numbers_class_check;
ALTER TABLE caller_numbers ADD CONSTRAINT caller_numbers_class_check CHECK (number_class IN ('presented', 'withheld', 'unrecognised'));
ALTER TABLE caller_numbers ADD CONSTRAINT caller_numbers_key_only_presented CHECK (number_key IS NULL OR number_class = 'presented');
ALTER TABLE caller_numbers ADD CONSTRAINT caller_numbers_key_length CHECK (number_key IS NULL OR octet_length(number_key) = 32);
CREATE INDEX caller_numbers_lookup_idx ON caller_numbers (client_id, number_key, started_at DESC) WHERE number_key IS NOT NULL;
