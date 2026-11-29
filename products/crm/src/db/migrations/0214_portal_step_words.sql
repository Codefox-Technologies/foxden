-- The partner portal's own word for a step (portal_step_words, 28 Oct 2026).
--
-- The meeting stages' out-of-the-box words became the neutral ones a fresh
-- install writes ("Meeting booked", "Meeting held"), so an instance whose
-- meeting-held stage still says the old word, "Discovery sat", now reads it as
-- its own rename, and the portal shows a stage's renamed word. Its partners
-- read "Discovery held" until today; this writes that word as the portal's,
-- on such an instance only, so nothing a partner reads moves. An instance that
-- renamed the stage, or set the setting, is left as it is, and so is a fresh
-- database: its stage rows still hold 0143's words until scripts/bootstrap.mjs
-- writes the neutral ones, and it has no brand until then.
--
-- Rollback: DELETE FROM app_settings WHERE key = 'portal_step_words'
--   AND value = 'discovery_held=Discovery held';
INSERT INTO app_settings (key, value)
SELECT 'portal_step_words', 'discovery_held=Discovery held'
WHERE EXISTS (
  SELECT 1 FROM option_list_items
  WHERE list = 'lead_stage' AND key = 'discovery_completed' AND label = 'Discovery sat'
)
AND EXISTS (SELECT 1 FROM brands)
ON CONFLICT (key) DO NOTHING;
