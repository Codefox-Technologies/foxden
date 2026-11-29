-- Library, 0098: an organisation's own room types, beside the four it was given (product owner, 16 Nov 2026: a room
-- is the customer's process, so what a new room starts with is theirs to add to, rename, hide and choose from).
-- Additive: three columns, NULL for every row there is, and two checks widened. No row of `room_presets` or `rooms`
-- is rewritten, and every room keeps the kind it has, so none reads differently because of this migration.
--
-- - `room_presets.kind` and `rooms.preset` may now also be an organisation's own kind, `own-` and 6 to 32 lowercase
--   letters and digits (lib/rooms/room-types.ts makes it), beside deal, diligence, investor and custom. A room made
--   from one of its organisation's own types keeps that kind as the four keep theirs, so every read by a room's kind
--   (its pages' downloads, stamp and printing, its NDA) finds its type the same way.
-- - `room_presets.hidden_at`: when a manager stopped offering the type to new rooms; NULL is offered. A room made
--   from it before keeps it and reads its settings as before.
-- - `room_presets.is_default`: TRUE on the one type a new room starts from unless its maker picks another, else
--   NULL. An organisation with none marked starts from `custom`, as every organisation did before this migration.
-- - `room_presets.position`: where one of the organisation's own types is listed among them, lower first; NULL for
--   the four, which keep their order and come first.

ALTER TABLE room_presets
  DROP CONSTRAINT room_presets_kind_check,
  ADD CONSTRAINT room_presets_kind_check CHECK (kind IN ('deal','diligence','investor','custom') OR kind ~ '^own-[a-z0-9]{6,32}$'),
  ADD COLUMN hidden_at timestamptz,
  ADD COLUMN is_default boolean CHECK (is_default),
  ADD COLUMN position integer;

CREATE UNIQUE INDEX room_presets_one_default ON room_presets (organisation_id) WHERE is_default;

ALTER TABLE rooms
  DROP CONSTRAINT rooms_preset_check,
  ADD CONSTRAINT rooms_preset_check CHECK (preset IN ('deal','diligence','investor','custom') OR preset ~ '^own-[a-z0-9]{6,32}$');
