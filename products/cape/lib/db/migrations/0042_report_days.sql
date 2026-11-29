-- Cape Calls — 0042: Reports — a daily rollup, so a long range reads days, not
-- 15-minute slots (plan 02 P6, stage 4d; review 4a I4).
--
-- A year is 35 040 slots per line × queue; summing them took 410–480 ms on one
-- client's year and grows with every line. A day row per (client, local day of
-- the reporting zone) holds the sums of that day's slots, so a year is 365
-- rows per line × queue.
--
--  1. `report_days` — one row per (client, local day): its UTC bounds as the
--     reporting zone draws them (BK-3: 92, 96 or 100 slots), and whether its
--     rollup is current. The projector marks a day stale in the same
--     transaction that changes one of its slots' buckets — a restated slot
--     restates its day — and rolls the day up again from the slot buckets
--     once the day has ended (never patched: the day is the fold of its
--     slots, as a slot is the fold of its facts). A held call (LF-3, 0027)
--     changes no bucket, so it changes no day either.
--  2. Five `*_days` tables, the bucket tables' sums per day_start in place of
--     slot_start. No personal data; kept indefinitely like the buckets.
--  3. A report reads a day from its rollup only when the day row is current
--     and its zone and bounds are exactly the window's day; any other day —
--     today, a stale day, a day drawn in another zone — is read from its
--     slots. So the rollup can make a report faster, never different.
--  4. `report_cursor.day_zone` — the zone the day rows are drawn in. When the
--     calendar's zone changes (or on the first pass after this migration) the
--     projector redraws every day in the new zone and rolls them up again.
--  5. Restated slots get a partial index: the report lists them per window.
--  6. Caller history at BPO scale (plan 02 P6's gate: a number with 500
--     calls in ≤ 50 ms). Two lookups it makes per listed call had no index
--     of their own: "was this call wrapped up?" was a BitmapAnd over every
--     `wrapup.recorded` event in the log — it grew with the whole log, not
--     with the number's calls (~0.35 ms a call with 1 400 wrap-ups in the
--     log) — and "is this recording a worklist voicemail?" scanned
--     `worklist_items` for its segment. Both become one index probe.

CREATE TABLE report_days (
  client_id text NOT NULL,
  day_start timestamptz NOT NULL CHECK (report_is_slot(day_start)),
  tenant_id text NOT NULL,
  day_end timestamptz NOT NULL CHECK (report_is_slot(day_end)),
  zone text NOT NULL,
  stale boolean NOT NULL DEFAULT true,
  computed_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz,
  last_error text,
  PRIMARY KEY (client_id, day_start),
  CHECK (day_end > day_start)
);
CREATE INDEX report_days_stale_idx ON report_days (day_end) WHERE stale;

CREATE TABLE report_visit_days (LIKE report_visit_buckets INCLUDING CONSTRAINTS);
ALTER TABLE report_visit_days RENAME COLUMN slot_start TO day_start;
ALTER TABLE report_visit_days ADD PRIMARY KEY (client_id, day_start, queue_id, number_id, sl_threshold_s, short_s);

CREATE TABLE report_arrival_days (LIKE report_arrival_buckets INCLUDING CONSTRAINTS);
ALTER TABLE report_arrival_days RENAME COLUMN slot_start TO day_start;
ALTER TABLE report_arrival_days ADD PRIMARY KEY (client_id, day_start, number_id);

CREATE TABLE report_contact_days (LIKE report_contact_buckets INCLUDING CONSTRAINTS);
ALTER TABLE report_contact_days RENAME COLUMN slot_start TO day_start;
ALTER TABLE report_contact_days ADD PRIMARY KEY (client_id, day_start, number_id, outcome, end_cause, number_class);

CREATE TABLE report_worklist_days (LIKE report_worklist_buckets INCLUDING CONSTRAINTS);
ALTER TABLE report_worklist_days RENAME COLUMN slot_start TO day_start;
ALTER TABLE report_worklist_days ADD PRIMARY KEY (client_id, day_start, number_id);

CREATE TABLE report_first_contact_days (LIKE report_first_contact_buckets INCLUDING CONSTRAINTS);
ALTER TABLE report_first_contact_days RENAME COLUMN slot_start TO day_start;
ALTER TABLE report_first_contact_days ADD PRIMARY KEY (client_id, day_start, queue_id, number_id);

ALTER TABLE report_cursor ADD COLUMN day_zone text;

CREATE INDEX report_slots_restated_idx ON report_slots (client_id, slot_start) WHERE restated_at IS NOT NULL;

CREATE INDEX call_events_wrapup_idx ON call_events (interaction_id, log_position) WHERE type = 'wrapup.recorded';
CREATE INDEX worklist_items_segment_idx ON worklist_items (segment_id) WHERE segment_id IS NOT NULL;
