-- Prospecting's ideal customer is the campaign's data (configuration plan,
-- Later, PART-01, PLAT-05). A campaign revision held the KEYS of the signal
-- packs it picked from a catalogue in code, one instance's ideal customer. Each
-- revision now holds its packs whole, edited on the campaign form, and the
-- catalogue is gone from the code.
--
-- Every revision that names catalogue keys gets those packs, in the
-- catalogue's order (the order they scored in), as the code defined them, so
-- every score reads the same terms and points as before. A key the catalogue
-- never had scored nothing and is dropped. The catalogue that one instance used
-- is not part of the public source, so here it is empty: a revision naming keys
-- is left with no pack.
--
-- The guard is the revision itself: a revision naming keys was scored with the
-- catalogue's packs on whatever instance it is. A fresh install has no
-- revision, and its first campaign starts with no pack until somebody writes one.
--
-- To undo on a test database: set signal_packs back to the array of each
-- pack's key; production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

WITH catalogue AS (
  SELECT c.value->>'key' AS key, c.value AS pack, c.ord
  FROM jsonb_array_elements($packs$[]$packs$::jsonb) WITH ORDINALITY AS c(value, ord)
)
UPDATE acquisition_campaign_revisions r
SET signal_packs = COALESCE(
  (SELECT jsonb_agg(c.pack ORDER BY c.ord) FROM catalogue c WHERE r.signal_packs ? c.key),
  '[]'::jsonb
)
WHERE jsonb_typeof(r.signal_packs) = 'array'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.signal_packs) e WHERE jsonb_typeof(e) = 'string');
