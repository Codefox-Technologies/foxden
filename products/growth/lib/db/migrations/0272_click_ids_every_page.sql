-- Revenue, the defaults pass (row T5): an ad click id's kind is read on every counted page from a browser that sends no
-- Global Privacy Control, so a visit from an ad counts as paid for everyone; its value is kept for a remembered browser
-- while an ad account is connected (keep_click_ids, on by default, still a switch). A site's own switch, Ad click ids
-- only after a yes, keeps the old way.
--
-- A site's switches are columns of their own; a tool's move of one to the side that collects more waits for a person
-- while the hold is on, in `asked_flags` (key to value), beside the mode and the addresses asked for.
--
-- Every existing row takes the capable default, as a new one does (the lead's ruling on the defaults review's L3):
-- Growth has shipped to no one, and the owner wants the capable default everywhere. A company that wants the old way
-- turns the switch on.

ALTER TABLE tracked_sites ADD COLUMN clicks_after_yes boolean NOT NULL DEFAULT false;
ALTER TABLE tracked_sites ADD COLUMN asked_flags jsonb NOT NULL DEFAULT '{}'::jsonb
  CONSTRAINT tracked_sites_asked_flags_check CHECK (jsonb_typeof(asked_flags) = 'object');
ALTER TABLE tracked_sites DROP CONSTRAINT tracked_sites_ask_has_time;
ALTER TABLE tracked_sites ADD CONSTRAINT tracked_sites_ask_has_time
  CHECK ((asked_mode IS NULL AND cardinality(asked_hosts) = 0 AND asked_flags = '{}'::jsonb) = (asked_at IS NULL));

ALTER TABLE revenue_settings ALTER COLUMN keep_click_ids SET DEFAULT true;
UPDATE revenue_settings SET keep_click_ids = true WHERE id = 'default' AND NOT keep_click_ids AND updated_by IS NULL;
