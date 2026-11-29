-- Library, 0076: calls arrive (the hardening pass, H3; docs/brain.md, "Call notes"). Additive: four columns, one
-- constraint loosened, one new table. No row is rewritten, and no setting is written, so an install that existed
-- before keeps exactly the calls it took and the way it took them until an admin chooses otherwise.
--
-- 1. `brain_calls.shared`: whether Arctic shared the call with the whole organisation. Every call held today was
--    (Arctic sent no other), so the default is true. A call that was not arrives only where an admin chose "every
--    call matched to a company" (call notes' `calls` option), and is filed only in a company's space, never in the
--    space for calls with no company.
-- 2. `brain_calls.waiting_on`: what a waiting call waits on, as ids and names the Brain screen and `describe_brain`
--    can say ({"companies": [{"id", "name"}]} for a company with no space here yet, {"spaces": ["spc_..."]} for a
--    space the brain may not file in). NULL where the reason says it all, and on every call that waited before this.
-- 3. `brain_call_pages.company_id` may be NULL: a page in the space an admin names for calls with no company (call
--    notes' `unmatchedSpaceId` option) has no company. Its CHECK on the length stays, and passes a NULL.
-- 4. `brain_org_settings.arctic_calls` and `arctic_calls_at`: which calls Arctic last said it holds for the
--    organisation, and when, so the Brain screen can say whether Arctic has heard the admin's choice. Arctic's state,
--    not a setting: NULL until Arctic answers, and never part of the setup file.
-- 5. `brain_call_loads`: loading past calls, an admin's act and never the box's. A load is counted first (Arctic says
--    how many it would send: the dry run), then started by a person, then run a page at a time by the delivery lane,
--    holding Arctic's cursor here, so it survives a restart of either side; it can be stopped. At most one is counted
--    or running per organisation. Nothing creates one but an admin's button, `load_past_calls` or the box's script.

ALTER TABLE brain_calls ADD COLUMN shared boolean NOT NULL DEFAULT true;
ALTER TABLE brain_calls ADD COLUMN waiting_on jsonb CHECK (waiting_on IS NULL OR jsonb_typeof(waiting_on) = 'object');

ALTER TABLE brain_call_pages ALTER COLUMN company_id DROP NOT NULL;

ALTER TABLE brain_org_settings ADD COLUMN arctic_calls text CHECK (arctic_calls IS NULL OR arctic_calls IN ('shared','matched'));
ALTER TABLE brain_org_settings ADD COLUMN arctic_calls_at timestamptz;

CREATE TABLE brain_call_loads (
  id               text PRIMARY KEY CHECK (id ~ '^bcl_[A-Za-z0-9]{8,40}$'),
  organisation_id  text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  status           text NOT NULL CHECK (status IN ('counted','running','stopped','done','failed')),
  -- Only calls that started on or after this day; NULL for every call.
  since            date,
  -- Which calls it was counted for (call notes' `calls` option then); each page asks for the option as it is now.
  calls            text NOT NULL CHECK (calls IN ('shared','matched')),
  -- What Arctic said it would send when it was counted, and what it has queued since.
  total            integer NOT NULL CHECK (total >= 0),
  sent             integer NOT NULL DEFAULT 0 CHECK (sent >= 0),
  -- Arctic's cursor: where the last page ended. NULL before the first page.
  cursor           text CHECK (cursor IS NULL OR length(cursor) <= 200),
  pages            integer NOT NULL DEFAULT 0 CHECK (pages >= 0),
  -- Why it stopped or failed, as a code (stopped, arctic-unpaired, arctic-unreachable...).
  reason           text CHECK (reason IS NULL OR reason ~ '^[a-z][a-z0-9-]{0,39}$'),
  -- The admin who counted it and who started it (the box's script acts as an admin too).
  counted_by       text,
  started_by       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  CONSTRAINT brain_call_loads_finished CHECK ((status IN ('stopped','done','failed')) = (finished_at IS NOT NULL))
);
CREATE UNIQUE INDEX brain_call_loads_one_open_idx ON brain_call_loads (organisation_id) WHERE status IN ('counted','running');
CREATE INDEX brain_call_loads_org_idx ON brain_call_loads (organisation_id, created_at DESC);
