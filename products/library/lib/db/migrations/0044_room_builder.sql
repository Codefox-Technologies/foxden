-- Library, 0044: the room builder (the rooms redesign, its plan's §3 to §5 and §8; products/library/docs/rooms.md,
-- docs/gate.md). Additive: no existing row is rewritten. Every new column is NULL and the new table empty until an
-- owner acts, so every room behaves exactly as before (lib/rooms/migration-0044.int.test.ts proves it).
--
-- 1. **Each item opens after a step of its own.** `room_items.opens_after_step_id` names the last step of the room's
--    gate it needs: a visitor takes the steps in order, so an item that opens after step 2 opens once steps 1 and 2
--    are done. NULL is every live step, which is the rule every room had before. Only a gated item names one.
--    `gate_steps` gains a key on (organisation, room, id) so an item can name only its own room's step; a step
--    removed for good leaves its items on NULL, and the engine treats a named step no longer live as every live
--    step (it fails closed).
-- 2. **Links sealed, so they can be copied again.** `invitees.token_sealed` and `rooms.join_token_sealed` hold the
--    link's token in a secretbox under the app's secret (salt `library-room-links`, as a mirror's credential is
--    sealed). Lookups stay by the SHA-256 digest, so the link grammar is untouched. A link made before this
--    migration has no sealed token and cannot be copied; its owner makes a new one. Neither column ever leaves in
--    an export.
-- 3. **When a link was sent and copied** (`invitees.sent_at`, `invitees.link_copied_at`).
-- 4. **A room deleted, softly** (`rooms.deleted_at` and `rooms.deleted_by`, set together): every link of a deleted
--    room answers as an unknown link does, while its visits, imported history and ledger stay, and retention keeps
--    running. There is no hard delete: the cascades would erase the imported history.
-- 5. **A room's welcome note** (`rooms.welcome_note`), the visitor's arrival card.
-- 6. **The organisation's own NDA for a kind of room** (`room_presets.terms_page_id`, `terms_version_id`), set by
--    an admin: "opens after the NDA" uses it when the room has no NDA step yet.
-- 7. **`room_previews`.** A room's owner sees it as one invitee would, through a link that lasts 30 minutes and
--    records nothing: the token's digest only, the invitee previewed, who asked, when it ends.

-- ── 1. Each item opens after a step of its own ──────────────────────────────────────────────────

ALTER TABLE gate_steps
  ADD CONSTRAINT gate_steps_room_step_key UNIQUE (organisation_id, room_id, id);

ALTER TABLE room_items
  ADD COLUMN opens_after_step_id text,
  ADD CONSTRAINT room_items_opens_after_step_fk FOREIGN KEY (organisation_id, room_id, opens_after_step_id)
    REFERENCES gate_steps (organisation_id, room_id, id) ON DELETE SET NULL (opens_after_step_id),
  ADD CONSTRAINT room_items_opens_after_only_gated CHECK (opens_after_step_id IS NULL OR gated);

-- ── 2, 3. Sealed links, sent and copied ─────────────────────────────────────────────────────────

ALTER TABLE invitees
  ADD COLUMN token_sealed text CHECK (token_sealed ~ '^v1:'),
  ADD COLUMN sent_at timestamptz,
  ADD COLUMN link_copied_at timestamptz;

-- ── 2, 4, 5. A room's join link sealed, its deletion, its welcome note ─────────────────────────

ALTER TABLE rooms
  ADD COLUMN join_token_sealed text CHECK (join_token_sealed ~ '^v1:'),
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by text,
  ADD COLUMN welcome_note text CHECK (length(welcome_note) BETWEEN 1 AND 2000),
  ADD CONSTRAINT rooms_join_sealed_has_hash CHECK (join_token_sealed IS NULL OR join_token_hash IS NOT NULL),
  ADD CONSTRAINT rooms_deleted_by_whom CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),
  ADD CONSTRAINT rooms_deleted_by_fk FOREIGN KEY (organisation_id, deleted_by) REFERENCES users (organisation_id, id);

-- ── 6. The organisation's own NDA for a kind of room ────────────────────────────────────────────

ALTER TABLE room_presets
  ADD COLUMN terms_page_id text,
  ADD COLUMN terms_version_id text,
  ADD CONSTRAINT room_presets_terms_page_fk FOREIGN KEY (organisation_id, terms_page_id) REFERENCES pages (organisation_id, id) ON DELETE SET NULL (terms_page_id),
  ADD CONSTRAINT room_presets_terms_version_fk FOREIGN KEY (organisation_id, terms_version_id) REFERENCES versions (organisation_id, id) ON DELETE SET NULL (terms_version_id);

-- ── 7. Previews ─────────────────────────────────────────────────────────────────────────────────

CREATE TABLE room_previews (
  token_hash          text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  invitee_id          text NOT NULL,                                -- whom the owner sees it as
  viewer_id           text NOT NULL,                                -- who asked for it
  created_at          timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, viewer_id) REFERENCES users (organisation_id, id),
  CONSTRAINT room_previews_ends_later CHECK (expires_at > created_at)
);
CREATE INDEX room_previews_expiry_idx ON room_previews (expires_at);
