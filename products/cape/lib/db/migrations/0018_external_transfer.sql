-- Cape Calls — 0018: anchored external transfer (`05` v3 TR-1 … TR-4, QT-6/QT-7;
-- `02` v4 §4.12 TX-1, TX-2, TX-4 … TX-6, TX-8; M1 slice 3b).
--
-- Four pieces:
--
--  1. `transfer_destinations` — the admin-managed allowlist. An agent never
--     types a number: a transfer names one of these rows, and the decision and
--     the executor's fence both re-read it (TR-3 "passes §7 at the fence";
--     `02` PR-3c's M1 destination allow-list). Removing a destination archives
--     it — past transfers keep pointing at the row they used — and an archived
--     row is refused from then on, including by a command already committed.
--     The per-destination `max_minutes` is the transfer purpose's maximum
--     duration (CL-4): the provider-side `TimeLimit` on the leg and the engine
--     timer that ends it, and therefore the bound the spend maximum is
--     computed from (QT-6).
--  2. `transfers` gains the external kind. `external-anchored` is `06` VOC-2's
--     transfer KIND (TR-2), never an interaction outcome: the customer stays
--     anchored in our conference and the external party is added to it as a
--     participant. Twilio declares `external-released` `no` (`05` §3.5), so it
--     is not representable here. The row names the destination, the external
--     leg we originated, the origination command, the duration cap it was
--     given, and — after the external party connected — when they left and
--     whether the customer was rescued back to the queue (TX-2).
--  3. `queue_visits.cause` gains `rescue`: TX-2's re-queue of a customer whose
--     external transferee left first.
--  4. Nothing else. The reservation ledger (`06` §11) does not exist yet; the
--     M1 bound on external spend is the per-client concurrency and daily
--     counts the decision and the fence enforce (see `lib/engine/external-transfer.ts`)
--     times each destination's duration cap.

CREATE TABLE transfer_destinations (
  id text PRIMARY KEY, -- xtd_
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  label text NOT NULL,
  e164 text NOT NULL,
  max_minutes integer NOT NULL DEFAULT 30,
  created_by text REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  archived_by text REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT transfer_destinations_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id) REFERENCES clients (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT transfer_destinations_label_nonblank CHECK (char_length(btrim(label)) BETWEEN 1 AND 80),
  -- E.164: a plus, a non-zero country code digit, 8–15 digits in all.
  CONSTRAINT transfer_destinations_e164_check CHECK (e164 ~ '^\+[1-9][0-9]{7,14}$'),
  CONSTRAINT transfer_destinations_max_minutes_check CHECK (max_minutes BETWEEN 1 AND 120),
  CONSTRAINT transfer_destinations_archive_whole CHECK ((archived_at IS NULL) = (archived_by IS NULL))
);
CREATE UNIQUE INDEX transfer_destinations_one_live_idx ON transfer_destinations (client_id, e164) WHERE archived_at IS NULL;
CREATE INDEX transfer_destinations_tenant_idx ON transfer_destinations (tenant_id, archived_at);

ALTER TABLE transfers ADD COLUMN destination_id text REFERENCES transfer_destinations(id) ON DELETE RESTRICT;
ALTER TABLE transfers ADD COLUMN external_leg_id text REFERENCES legs(id) ON DELETE RESTRICT;
ALTER TABLE transfers ADD COLUMN originate_command_id text REFERENCES commands(id) ON DELETE RESTRICT;
-- CL-4 for this leg: the destination's cap, fixed when the transfer was decided.
ALTER TABLE transfers ADD COLUMN max_seconds integer;
-- After a connected external transfer: the external party's departure, the
-- engine ending the leg at its cap, and TX-2's rescue visit.
ALTER TABLE transfers ADD COLUMN external_ended_at timestamptz;
ALTER TABLE transfers ADD COLUMN capped_at timestamptz;
ALTER TABLE transfers ADD COLUMN rescue_visit_id text REFERENCES queue_visits(id) ON DELETE RESTRICT;

ALTER TABLE transfers DROP CONSTRAINT transfers_kind_check;
ALTER TABLE transfers ADD CONSTRAINT transfers_kind_check CHECK (kind IN ('agent', 'queue', 'external-anchored'));
ALTER TABLE transfers DROP CONSTRAINT transfers_target_matches_kind;
ALTER TABLE transfers ADD CONSTRAINT transfers_target_matches_kind CHECK (
  (kind = 'agent' AND target_user_id IS NOT NULL AND target_queue_id IS NULL AND reservation_until IS NOT NULL AND destination_id IS NULL)
  OR (kind = 'queue' AND target_queue_id IS NOT NULL AND target_user_id IS NULL AND destination_id IS NULL)
  OR (kind = 'external-anchored' AND destination_id IS NOT NULL AND external_leg_id IS NOT NULL AND originate_command_id IS NOT NULL
    AND max_seconds IS NOT NULL AND target_user_id IS NULL AND target_queue_id IS NULL AND reservation_until IS NOT NULL));
ALTER TABLE transfers ADD CONSTRAINT transfers_external_columns_only_external CHECK (kind = 'external-anchored'
  OR (external_leg_id IS NULL AND originate_command_id IS NULL AND max_seconds IS NULL AND external_ended_at IS NULL
    AND capped_at IS NULL AND rescue_visit_id IS NULL));
ALTER TABLE transfers ADD CONSTRAINT transfers_max_seconds_check CHECK (max_seconds IS NULL OR max_seconds BETWEEN 60 AND 7200);
-- Only a connected external transfer has an after-life.
ALTER TABLE transfers ADD CONSTRAINT transfers_external_end_needs_completion CHECK (
  (external_ended_at IS NULL AND capped_at IS NULL AND rescue_visit_id IS NULL) OR state = 'completed');
ALTER TABLE transfers ADD CONSTRAINT transfers_rescue_needs_end CHECK (rescue_visit_id IS NULL OR external_ended_at IS NOT NULL);
CREATE UNIQUE INDEX transfers_external_leg_idx ON transfers (external_leg_id) WHERE external_leg_id IS NOT NULL;
CREATE INDEX transfers_destination_idx ON transfers (destination_id);

ALTER TABLE queue_visits DROP CONSTRAINT queue_visits_cause_check;
ALTER TABLE queue_visits ADD CONSTRAINT queue_visits_cause_check CHECK (cause IN ('entry', 'transfer', 'transfer-return', 'rescue'));
