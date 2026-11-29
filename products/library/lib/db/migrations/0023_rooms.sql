-- Library, 0023: rooms (docs/2026-10-30-library-design.md §11, §16, §17; products/library/docs/rooms.md).
-- A room is a curated view of a space for named people outside the organisation. It never holds a copy
-- of anything: each item pins a version of a page, and everything a visitor reads goes through the
-- delivery boundary (lib/outsiders/deliver.ts), decided again at every view.
--
-- 1. **`room_presets`.** An organisation's starting settings for a new room of each kind (deal,
--    diligence, investor, custom), an admin's to change. A kind with no row starts from nothing set.
-- 2. **`rooms`.** Its space, kind, owner, who it is prepared for, its contact address, expiry,
--    verification on every visit, allowed and blocked email domains, whether anyone at an allowed
--    domain may invite themselves (through a join link whose token is kept as a digest only), how long
--    its visit records are kept (NULL: the life of the room), and its look: where it comes from
--    (`none`, `manual`, `org`, `fennec`) and, set by hand, an accent and a logo.
-- 3. **`room_items`.** One per thing the room shows, in order: an open cut (a page and a pinned
--    version), an optional locked cut, whether it is gated, its address (slug), the old addresses that
--    still lead to it (aliases), a download address and file name, its controls (downloads, a
--    watermark, printing), whether it is the home, its title and summary. Removing keeps the row; a
--    move or a purge withdraws it (`withdrawn_at`). The trash keeps a page a live item pins; a page
--    removed for good takes its removed or withdrawn items' rows, and their publications, with it.
-- 4. **`room_publications`.** What was published when: an item added, a new version of a cut, an item
--    removed. A visit records the version it saw; this is the room's side of that record.
-- 5. **`invitees`.** One link each: the token's SHA-256 only (22 characters for a link the old data
--    room minted, 43 for Library's), who it was made for, first and last seen, alerted, revoked.
-- 6. **`room_events`.** A generic log of what happens in a room (a download, a self-invitation, a
--    verification); visits and the gate write their own kinds into it.
-- 7. **`room_sources`.** Spaces whose managers let rooms show their pages (open question 3). A room's
--    own space always may.
-- 8. **An outsider's visit and codes for rooms.** `share_sessions` and `share_codes` (0021) carry a
--    room's as well as a share's: exactly one of the two, so one implementation verifies both.

CREATE TABLE room_presets (
  organisation_id     text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  kind                text NOT NULL CHECK (kind IN ('deal','diligence','investor','custom')),
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description         text CHECK (length(description) <= 300),
  verify_every_visit  boolean NOT NULL DEFAULT false,
  downloads           boolean NOT NULL DEFAULT true,
  watermark           boolean NOT NULL DEFAULT false,
  print               boolean NOT NULL DEFAULT true,
  expiry_days         integer CHECK (expiry_days BETWEEN 1 AND 3650),
  retention_days      integer CHECK (retention_days BETWEEN 1 AND 3650),
  updated_by          text,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, kind),
  FOREIGN KEY (organisation_id, updated_by) REFERENCES users (organisation_id, id)
);

CREATE TABLE rooms (
  id                  text PRIMARY KEY,                             -- rom_
  organisation_id     text NOT NULL,
  space_id            text NOT NULL,
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  preset              text NOT NULL CHECK (preset IN ('deal','diligence','investor','custom')),
  fennec_deal_id      text CHECK (length(fennec_deal_id) BETWEEN 1 AND 200),
  owner_id            text NOT NULL,
  prepared_for        text CHECK (length(prepared_for) BETWEEN 1 AND 120),
  contact_email       text CHECK (contact_email = lower(contact_email) AND length(contact_email) BETWEEN 3 AND 320),
  expires_at          timestamptz,
  verify_every_visit  boolean NOT NULL DEFAULT false,
  allowed_domains     text[] NOT NULL DEFAULT '{}',
  blocked_domains     text[] NOT NULL DEFAULT '{}',
  self_invite         boolean NOT NULL DEFAULT false,
  join_token_hash     text UNIQUE CHECK (join_token_hash ~ '^[0-9a-f]{64}$'),
  retention_days      integer CHECK (retention_days BETWEEN 1 AND 3650),
  look_source         text NOT NULL DEFAULT 'org' CHECK (look_source IN ('none','manual','org','fennec')),
  accent              text CHECK (accent ~ '^#[0-9a-f]{6}$'),
  logo                bytea,
  logo_type           text CHECK (logo_type IN ('image/png','image/jpeg','image/webp')),
  logo_sha256         text CHECK (logo_sha256 ~ '^[0-9a-f]{64}$'),
  created_by          text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, owner_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, created_by) REFERENCES users (organisation_id, id),
  CONSTRAINT rooms_logo_whole CHECK ((logo IS NULL) = (logo_type IS NULL) AND (logo IS NULL) = (logo_sha256 IS NULL)),
  CONSTRAINT rooms_domains_lowercase CHECK (allowed_domains = lower(allowed_domains::text)::text[] AND blocked_domains = lower(blocked_domains::text)::text[])
);
CREATE INDEX rooms_space_idx ON rooms (organisation_id, space_id);

CREATE TABLE room_items (
  id                  text PRIMARY KEY,                             -- rit_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  position            integer NOT NULL,
  page_id             text NOT NULL,                                -- the open cut
  version_id          text,                                         -- its pinned version; NULL once the version has gone
  locked_page_id      text,                                         -- the locked cut, shown while the gate is shut
  locked_version_id   text,
  gated               boolean NOT NULL DEFAULT false,
  is_home             boolean NOT NULL DEFAULT false,
  slug                text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  aliases             text[] NOT NULL DEFAULT '{}',
  title               text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  summary             text CHECK (length(summary) <= 600),
  download_alias      text CHECK (download_alias ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'),
  download_name       text CHECK (length(download_name) BETWEEN 1 AND 120),
  downloads           boolean NOT NULL DEFAULT true,
  watermark           boolean NOT NULL DEFAULT false,
  print               boolean NOT NULL DEFAULT true,
  added_by            text NOT NULL,
  added_at            timestamptz NOT NULL DEFAULT now(),
  removed_at          timestamptz,
  removed_by          text,
  withdrawn_at        timestamptz,
  withdrawn_why       text CHECK (withdrawn_why IN ('moved','purged')),
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE SET NULL (version_id),
  FOREIGN KEY (organisation_id, locked_page_id) REFERENCES pages (organisation_id, id) ON DELETE SET NULL (locked_page_id),
  FOREIGN KEY (organisation_id, locked_version_id) REFERENCES versions (organisation_id, id) ON DELETE SET NULL (locked_version_id),
  FOREIGN KEY (organisation_id, added_by) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, removed_by) REFERENCES users (organisation_id, id),
  CONSTRAINT room_items_withdrawn_says_why CHECK ((withdrawn_at IS NULL) = (withdrawn_why IS NULL)),
  CONSTRAINT room_items_download_named CHECK (download_alias IS NULL OR download_name IS NOT NULL),
  CONSTRAINT room_items_aliases_lowercase CHECK (aliases = lower(aliases::text)::text[])
);
CREATE INDEX room_items_room_idx ON room_items (room_id, position) WHERE removed_at IS NULL;
CREATE INDEX room_items_page_idx ON room_items (organisation_id, page_id);
CREATE INDEX room_items_locked_page_idx ON room_items (organisation_id, locked_page_id) WHERE locked_page_id IS NOT NULL;
CREATE UNIQUE INDEX room_items_slug_idx ON room_items (room_id, slug) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX room_items_download_idx ON room_items (room_id, lower(download_alias)) WHERE removed_at IS NULL AND download_alias IS NOT NULL;
CREATE UNIQUE INDEX room_items_one_home_idx ON room_items (room_id) WHERE removed_at IS NULL AND is_home;

CREATE TABLE room_publications (
  id                  text PRIMARY KEY,                             -- rpb_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  item_id             text NOT NULL,
  action              text NOT NULL CHECK (action IN ('added','published','removed')),
  version             integer,                                      -- the open cut's version number, as published
  locked_version      integer,                                      -- the locked cut's
  published_by        text NOT NULL,
  published_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, item_id) REFERENCES room_items (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, published_by) REFERENCES users (organisation_id, id)
);
CREATE INDEX room_publications_item_idx ON room_publications (item_id, published_at DESC);

CREATE TABLE invitees (
  id                  text PRIMARY KEY,                             -- inv_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  token_hash          text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  legacy_token        boolean NOT NULL DEFAULT false,               -- a 22-character link the old data room minted
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email               text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
  company             text CHECK (length(company) BETWEEN 1 AND 120),
  role                text CHECK (length(role) BETWEEN 1 AND 80),
  fennec_contact_id   text CHECK (length(fennec_contact_id) BETWEEN 1 AND 200),
  self_invited        boolean NOT NULL DEFAULT false,
  invited_by          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  first_seen_at       timestamptz,
  last_seen_at        timestamptz,
  alerted_at          timestamptz,
  revoked_at          timestamptz,
  revoked_by          text,
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invited_by) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, revoked_by) REFERENCES users (organisation_id, id),
  -- Someone who invited themselves has no inviter; an invitation imported from the old data room may have none either.
  CONSTRAINT invitees_self_has_no_inviter CHECK (NOT self_invited OR invited_by IS NULL)
);
CREATE INDEX invitees_room_idx ON invitees (room_id, created_at);
-- One live invitation per address in a room: the owner makes its link again rather than a second one.
CREATE UNIQUE INDEX invitees_one_live_idx ON invitees (room_id, email) WHERE revoked_at IS NULL;

CREATE TABLE room_events (
  id                  text PRIMARY KEY,                             -- rev_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  invitee_id          text,
  item_id             text,
  kind                text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9.-]{0,59}$'),
  data                jsonb,
  at                  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE,
  -- The log outlives an item's row (a page removed for good from the trash takes its removed items with it).
  FOREIGN KEY (organisation_id, item_id) REFERENCES room_items (organisation_id, id) ON DELETE SET NULL (item_id)
);
CREATE INDEX room_events_room_idx ON room_events (room_id, at DESC);

CREATE TABLE room_sources (
  organisation_id     text NOT NULL,
  space_id            text NOT NULL,
  enabled_by          text NOT NULL,
  enabled_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, space_id),
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, enabled_by) REFERENCES users (organisation_id, id)
);

ALTER TABLE share_sessions
  ALTER COLUMN share_id DROP NOT NULL,
  ADD COLUMN room_id text,
  ADD COLUMN invitee_id text,
  ADD FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  ADD FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT share_sessions_one_scope CHECK (num_nonnulls(share_id, room_id) = 1 AND (room_id IS NULL OR invitee_id IS NOT NULL));

ALTER TABLE share_codes
  ALTER COLUMN share_id DROP NOT NULL,
  ADD COLUMN room_id text,
  ADD COLUMN invitee_id text,
  ADD FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  ADD FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT share_codes_one_scope CHECK (num_nonnulls(share_id, room_id) = 1 AND (invitee_id IS NULL OR room_id IS NOT NULL));
CREATE INDEX share_codes_room_idx ON share_codes (room_id, email, created_at DESC) WHERE room_id IS NOT NULL;
