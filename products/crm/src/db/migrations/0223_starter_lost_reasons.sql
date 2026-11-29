-- Fennec, 0223: a fresh install starts with lost reasons, as it always started with disqualify reasons (0136).
--
-- Soft-launch test, 23 Nov 2026: on a new install the lost dialog offered no reason at all, only an "Edit list"
-- with nothing beside it, so every loss was free text and "lost by reason" split one reason into many spellings.
-- These are starting words, data like the rest of the list: an admin renames, reorders and archives them beside
-- the lost dialog (Edit list) or on Settings, Picklists, and a loss can still be written in full.
--
-- Only a list that has no lost reasons yet gets them: an instance whose admin already made its own keeps it.
-- Data only. To undo on a test database: DELETE FROM option_list_items WHERE list = 'lost_reason'.
SET LOCAL lock_timeout = '5s';

INSERT INTO option_list_items (list, key, label, position)
SELECT 'lost_reason', v.key, v.label, v.position
FROM (VALUES
  ('price', 'Price', 1),
  ('competitor', 'Chose a competitor', 2),
  ('no_budget', 'No budget', 3),
  ('timing', 'Timing', 4),
  ('no_decision', 'No decision', 5),
  ('went_silent', 'Went silent', 6),
  ('other', 'Other', 7)
) AS v(key, label, position)
WHERE NOT EXISTS (SELECT 1 FROM option_list_items WHERE list = 'lost_reason');
