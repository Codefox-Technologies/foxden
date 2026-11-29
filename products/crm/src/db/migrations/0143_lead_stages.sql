-- Lead stages as an ordered list with roles (the configuration plan of 22 Oct,
-- Decisions 1 and 2). The eight stages of the lead funnel become rows of
-- option_list_items under the list 'lead_stage': the key leads.status stores
-- (never changes: audit rows and reports hold it), the word people read, its
-- place on the strip, and its role, which is what every rule asks instead of
-- the key. Two flags come with them for the next pieces: pipeline (where
-- outreach ends and pipeline begins) and converts (which stages convert to an
-- opportunity). Both start false and are written by their own migrations.
--
-- The rows are written in today's order, each with the word the instance shows
-- today: its lead_stage_labels pair where it set one, else the shipped word.
-- So no instance reads a different word. lead_stage_labels is read from these
-- rows from now on and is no longer stored on its own; its row stays for one
-- release so rolling the image back finds it. A fresh install's neutral words
-- (Meeting booked rather than Discovery booked) are written by
-- scripts/bootstrap.mjs, which runs only on an empty database.
--
-- The role column and its CHECK are migration 0142's (the client record's
-- lists), which production applied first: this widens its two CHECKs in its
-- style, the list CHECK with lead_stage and the role CHECK with the lead
-- stage's roles (modules/settings/option-roles.ts holds the same pairs), and
-- adds the two flags. Two CHECKs swapped and two columns with constant
-- defaults are catalogue-only changes on Postgres 11+ (no rewrite); the insert
-- is eight rows. To undo on a test database, in this order:
--   DELETE FROM option_list_items WHERE list = 'lead_stage';
--   DROP INDEX option_list_items_one_role;
--   ALTER TABLE option_list_items DROP COLUMN pipeline, DROP COLUMN converts,
--     then put back 0142's two CHECKs;
--   DELETE FROM schema_migrations WHERE name = '0143_lead_stages.sql';
-- Production rolls back the image.
SET LOCAL lock_timeout = '5s';

ALTER TABLE option_list_items
  DROP CONSTRAINT option_list_items_list_check,
  ADD CONSTRAINT option_list_items_list_check
    CHECK (list IN ('call_outcome', 'disqualify_reason', 'lost_reason', 'document_kind', 'decision_topic', 'lead_stage')),
  DROP CONSTRAINT option_list_items_role_check,
  ADD CONSTRAINT option_list_items_role_check
    CHECK (role IS NULL
      OR (list = 'decision_topic' AND role = 'cumulative')
      OR (list = 'lead_stage' AND role IN ('start', 'attempted', 'reached', 'meeting_booked', 'meeting_held', 'converted', 'parked', 'disqualified'))),
  ADD COLUMN pipeline boolean NOT NULL DEFAULT false,
  ADD COLUMN converts boolean NOT NULL DEFAULT false;

-- One lead stage a role: a rule that asks "the meeting-held stage" gets one
-- answer. Lead stages only: several decision topics share cumulative.
CREATE UNIQUE INDEX option_list_items_one_role ON option_list_items (role) WHERE list = 'lead_stage' AND role IS NOT NULL;

WITH configured AS (
  SELECT btrim(split_part(pair, '=', 1)) AS key, btrim(substr(pair, strpos(pair, '=') + 1)) AS label
  FROM app_settings, regexp_split_to_table(value, ',') AS pair
  WHERE app_settings.key = 'lead_stage_labels' AND strpos(pair, '=') > 0
)
INSERT INTO option_list_items (list, key, label, position, role)
SELECT 'lead_stage', s.key, coalesce(nullif((SELECT c.label FROM configured c WHERE c.key = s.key LIMIT 1), ''), s.label), s.position, s.role
FROM (VALUES
  ('new', 'New', 1, 'start'),
  ('outreach_attempted', 'Outreach attempted', 2, 'attempted'),
  ('contacted', 'Contacted', 3, 'reached'),
  ('discovery_booked', 'Discovery booked', 4, 'meeting_booked'),
  ('discovery_completed', 'Discovery sat', 5, 'meeting_held'),
  ('converted', 'Converted', 6, 'converted'),
  ('nurture', 'Nurture', 7, 'parked'),
  ('disqualified', 'Disqualified', 8, 'disqualified')
) AS s(key, label, position, role)
ON CONFLICT (list, key) DO NOTHING;
