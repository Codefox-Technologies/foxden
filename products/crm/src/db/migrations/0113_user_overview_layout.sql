-- One person's own Overview (runtime configurability; Anselm, 5 Oct: "the
-- configurable dashboard is like the first thing you do in a CRM"): the
-- widgets in the order they draw them and the cards they switched off, as
-- {"order": [...], "off": [...]} (modules/settings/overview-cards.ts).
--
-- NULL means no layout of their own: they see the team's starting layout,
-- the settings overview_cards_order and overview_cards_off. Every existing row
-- reads NULL, so production's Overview looks exactly as before.
--
-- A nullable column with no default is a catalogue change, not a table
-- rewrite; the short lock timeout keeps a busy users table from queueing
-- sign-ins behind it. To undo on a test database:
-- ALTER TABLE users DROP COLUMN overview_layout; production rolls back the
-- image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE users ADD COLUMN overview_layout jsonb;
