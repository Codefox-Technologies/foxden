-- Library, 0084: moments, the brain hearing the suite's events (the hardening pass, H11; docs/moments.md). Additive:
-- one capability added to three CHECKs, two new tables. No row is written, so nothing switches on by upgrading.
--
-- 1. `moments` joins the brain's capabilities (`brain_settings`, `brain_space_settings`, `brain_runs`): exactly the
--    values 0081 listed (0064's four and `page`), and `moments`. A later part widens them again with every value listed
--    here. Like every part it follows `organisations.brain_on_by_default` while no admin set it, but each moment is its
--    own option and every option is off until an admin switches it on (lib/brain/moments/registry.ts), so a fresh
--    install and an upgraded one alike act on no event until a person chooses one, and no `off` row is written.
--    `brain_runs` can be large, so its CHECK is added `NOT VALID` here (every new row is checked at once, nothing is
--    scanned under the exclusive lock the DROP takes) and validated in its own file and transaction,
--    0084_brain_moments_validate.sql, as 0081 did. The two settings tables are a few rows per organisation.
-- 2. `suite_event_inbox`: each event Admin delivered for a moment that was on when it arrived, kept once by
--    (product, event id), the producer's own id, so a retried or replayed delivery acts once. Ids and enum-like facts
--    only (the contract is strict: `@codefox/shared/contracts/suite-events.ts`), the organisation it was routed to,
--    and what the moment made of it: queued, done, no place (with the reason as a code), skipped, or parked after its
--    last try (with the reason). Kept for 30 days by the brain sweep; what a moment filed is recorded by the page it
--    filed (its key), never here, so forgetting needs no row from this table.
-- 3. `suite_event_subscription`: what Library last asked Admin for (the event types of the moments switched on
--    anywhere here) and what Admin answered, so the Brain screen can say whether Admin delivers them. One row, the
--    box's: Admin keeps one subscription per product.
-- 4. `brain_moment_on`: since when each moment has been on in an organisation (the part's switch and the moment's
--    own, both on), written when it goes on and removed when it goes off. A moment acts only on what happened after
--    it: switching one on never files what was signed before, and switching it off and on again never sweeps in what
--    was signed while it was off.
-- 5. `brain_moment_filings`: what a moment filed, one row per document, kept for good (ids only): the page, its
--    space, the agent that filed it. It outlives the page (a person's trash is emptied in time), the inbox (30 days)
--    and the run log (90), so a document is never filed twice, and a withdrawal knows whose lines are the brain's.

ALTER TABLE brain_settings DROP CONSTRAINT brain_settings_capability_check;
ALTER TABLE brain_settings ADD CONSTRAINT brain_settings_capability_check CHECK (capability IN ('listen','followup','brief','garden','page','moments'));
ALTER TABLE brain_space_settings DROP CONSTRAINT brain_space_settings_capability_check;
ALTER TABLE brain_space_settings ADD CONSTRAINT brain_space_settings_capability_check CHECK (capability IN ('listen','followup','brief','garden','page','moments'));
ALTER TABLE brain_runs DROP CONSTRAINT brain_runs_capability_check;
ALTER TABLE brain_runs ADD CONSTRAINT brain_runs_capability_check CHECK (capability IN ('listen','followup','brief','garden','page','moments')) NOT VALID;

CREATE TABLE suite_event_inbox (
  -- The producer and its own id for the event: unique per producer, the same on every retry.
  product          text NOT NULL CHECK (product IN ('fennec','arctic','corsac')),
  event_id         text NOT NULL CHECK (event_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  organisation_id  text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  moment           text NOT NULL CHECK (moment ~ '^[a-z][a-z0-9-]{0,39}$'),
  type             text NOT NULL CHECK (length(type) BETWEEN 1 AND 80),
  occurred_at      timestamptz NOT NULL,
  received_at      timestamptz NOT NULL DEFAULT now(),
  subject          jsonb NOT NULL CHECK (jsonb_typeof(subject) = 'object'),
  data             jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  status           text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','done','no-place','skipped','parked')),
  -- What came of it, as a code (filed, no-room, not-completed, failed...).
  result           text CHECK (result IS NULL OR result ~ '^[a-z][a-z0-9-]{0,39}$'),
  -- Ids only: the page and space a moment filed in, the stage a deal moved to. A parked event's reason as words.
  detail           jsonb CHECK (detail IS NULL OR jsonb_typeof(detail) = 'object'),
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  finished_at      timestamptz,
  PRIMARY KEY (product, event_id),
  CONSTRAINT suite_event_inbox_finished CHECK ((status = 'queued') = (finished_at IS NULL))
);
CREATE INDEX suite_event_inbox_last_idx ON suite_event_inbox (organisation_id, moment, received_at DESC);
CREATE INDEX suite_event_inbox_received_idx ON suite_event_inbox (received_at);

CREATE TABLE suite_event_subscription (
  id           text PRIMARY KEY CHECK (id = 'admin'),
  -- The types last asked for, and when.
  asked        text[] NOT NULL DEFAULT '{}',
  asked_at     timestamptz,
  -- How the last ask went: Admin answered, or why not.
  status       text CHECK (status IS NULL OR status IN ('subscribed','not_offered','refused','no_origin','unreachable','unreadable')),
  -- What Admin said it delivers now, whether an operator has the row switched on, and when it said so.
  types        text[],
  enabled      boolean,
  answered_at  timestamptz
);

CREATE TABLE brain_moment_on (
  organisation_id  text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  moment           text NOT NULL CHECK (moment ~ '^[a-z][a-z0-9-]{0,39}$'),
  on_since         timestamptz NOT NULL,
  PRIMARY KEY (organisation_id, moment)
);

CREATE TABLE brain_moment_filings (
  organisation_id  text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  moment           text NOT NULL CHECK (moment ~ '^[a-z][a-z0-9-]{0,39}$'),
  document_id      text NOT NULL CHECK (length(document_id) BETWEEN 1 AND 200),
  -- No foreign key on purpose: the record stays after the page is gone.
  page_id          text NOT NULL,
  space_id         text NOT NULL,
  filed_by         text NOT NULL,
  filed_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, moment, document_id)
);
