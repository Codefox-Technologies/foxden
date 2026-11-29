-- Cape Calls — 0013: M1 menu templates as data on the number (`00` §5 M1
-- admin: "IVR templates (straight to queue, open/closed, 1–5 menu)").
--
-- `menu_template` picks the template and `menu_settings` holds its settings;
-- `lib/engine/plan/menu.ts` is the one validator. The default is the path
-- every number already takes, so this migration changes no call. Settings
-- that fail validation at call time send the caller straight to the queue
-- (and say so in the log) rather than refusing the call. No admin UI edits
-- these yet (slice 4); `scripts/seed-menu.ts` and the harness set them.
ALTER TABLE numbers ADD COLUMN menu_template text NOT NULL DEFAULT 'straight-to-queue';
ALTER TABLE numbers ADD COLUMN menu_settings jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE numbers ADD CONSTRAINT numbers_menu_template_check CHECK (menu_template IN ('straight-to-queue', 'open-closed', 'menu'));
ALTER TABLE numbers ADD CONSTRAINT numbers_menu_settings_object CHECK (jsonb_typeof(menu_settings) = 'object');

-- A voicemail the caller chose from a menu is returned from the worklist too.
ALTER TABLE worklist_items DROP CONSTRAINT worklist_items_reason_check;
ALTER TABLE worklist_items ADD CONSTRAINT worklist_items_reason_check
  CHECK (reason IN ('closed-hours', 'no-agents', 'timed-out', 'outage', 'abandoned', 'menu'));
