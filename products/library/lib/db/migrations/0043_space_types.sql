-- Library, 0043: space types are configuration, not code (the owner's ruling of 3 Nov 2026; lib/spaces/types.ts).
-- Self-contained: it references organisations, users and spaces. 0037 and 0042 stay unused for good.
--
-- An organisation's vocabulary is its own: one install keeps clients, another matters, projects, properties or
-- departments. Until now a space's kind was one of five words in code (`personal`, `team`, `company`, `mirrored`,
-- `client`) and "Clients" a label in the rail. From here:
--
-- 1. **`space_types`**: one row per type an admin defines. Its names (`singular`, `plural`), its place in the
--    sidebar (`position`, `rail_cap`: NULL shows every space, N shows that many, pinned first then recent, then
--    "All <plural>"; `go_letters`), its look (a face, an icon from Library's own set, or one emoji), a link to a
--    record in another suite product (a Fennec company or a Fennec deal, at most one type per target), what its
--    spaces may do (`holds_rooms`, `outside_sharing`, `for_one_party`: a space's name is an outside party's),
--    the visibility a new space starts on, its slot in the graph, and the columns its collection page shows.
--    `legacy_kind` is the bridge to everything that still speaks the old words: MCP's `kind`, archives v1 to v4
--    and git import maps. `key` is fixed at creation: the collection page's URL, MCP's `type`, a map's `type`.
-- 2. **`spaces.kind` narrows to the mechanism**: `personal` (made at sign-in), `shared` (every space people make)
--    or `mirrored` (its pages come from git). Every shared or mirrored space has a type; a personal one has none.
--    `fennec_company_id` becomes `linked_record_id`, the record the space's type links to, unique per organisation
--    and type (it replaces `spaces_fennec_company_idx`). A space may wear its own look: an icon or an emoji (at
--    most one), and a hue (NULL is the hue its record's id, else its own id, hashes to).
-- 3. **`space_logos`**: a space's logo, uploaded by a manager (`upload`) or copied from its linked record
--    (`record`, Fennec's brand kit, read by the delivery lane). PNG, JPEG or WebP, checked by their bytes when
--    written, as a room's and the brand's are; never an SVG.
-- 4. **`space_pins`**: each person's pinned spaces, which a capped sidebar section shows first.
-- 5. **`space_type_receipts`**: `define_space_type` carries an idempotency key like every MCP write (§12), and a type
--    has no space to hang a `space_receipts` row on (0007).
--
-- The rows. Each organisation gets "Team spaces" (legacy kind `team`) and "Clients" (`client`, a face, six in the
-- sidebar, linked to Fennec companies, one party per space), and "Company spaces" (`company`) only where it already
-- has a company space. Team, company and client spaces become `shared` with their type; a mirrored space takes Team
-- spaces. Every linked company id is carried as it was: no shape check applies to a migrated value. Nothing else
-- changes: no row is added or removed outside `space_types`, and no space's name, slug, visibility or members move.

-- ── 1. Space types ──────────────────────────────────────────────────────────────────────────────

CREATE TABLE space_types (
  id                  text PRIMARY KEY,                                         -- spt_
  organisation_id     text NOT NULL REFERENCES organisations(id),
  key                 text NOT NULL CHECK (key ~ '^[a-z][a-z0-9-]{0,39}$'),
  singular            text NOT NULL CHECK (length(singular) BETWEEN 1 AND 40),
  plural              text NOT NULL CHECK (length(plural) BETWEEN 1 AND 40),
  position            integer NOT NULL,
  rail_cap            smallint CHECK (rail_cap BETWEEN 1 AND 50),
  go_letters          boolean NOT NULL DEFAULT true,
  look                text NOT NULL DEFAULT 'icon' CHECK (look IN ('face','icon','emoji')),
  icon                text CHECK (icon ~ '^[a-z][a-z0-9-]{0,39}$'),
  emoji               text CHECK (octet_length(emoji) BETWEEN 1 AND 64),
  link_app            text,
  link_record_type    text,
  holds_rooms         boolean NOT NULL DEFAULT true,
  outside_sharing     boolean NOT NULL DEFAULT true,
  for_one_party       boolean NOT NULL DEFAULT false,
  default_visibility  text NOT NULL DEFAULT 'private' CHECK (default_visibility IN ('org','admins','private')),
  graph_slot          smallint NOT NULL DEFAULT 1 CHECK (graph_slot BETWEEN 0 AND 3),
  columns             text[] NOT NULL DEFAULT '{}',
  legacy_kind         text CHECK (legacy_kind IN ('team','company','client')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, id),
  CONSTRAINT space_types_look_shape CHECK ((look = 'icon') = (icon IS NOT NULL) AND (look = 'emoji') = (emoji IS NOT NULL)),
  CONSTRAINT space_types_link_shape CHECK (
    (link_app IS NULL AND link_record_type IS NULL)
    OR (link_app = 'fennec' AND link_record_type IN ('company','deal'))
  ),
  CONSTRAINT space_types_columns_known CHECK (columns <@ ARRAY['record','pages','members','rooms','updated','visibility','created']::text[])
);
CREATE UNIQUE INDEX space_types_key_idx ON space_types (organisation_id, key);
CREATE UNIQUE INDEX space_types_legacy_idx ON space_types (organisation_id, legacy_kind) WHERE legacy_kind IS NOT NULL;
CREATE UNIQUE INDEX space_types_link_idx ON space_types (organisation_id, link_app, link_record_type) WHERE link_app IS NOT NULL;

-- The defaults, as lib/spaces/types.ts's DEFAULT_SPACE_TYPES makes them for a new organisation (the migration
-- test holds the two to each other). Ids are `spt_` and sixteen characters of Library's alphabet.
INSERT INTO space_types (id, organisation_id, key, singular, plural, position, rail_cap, go_letters, look, icon, default_visibility, graph_slot, columns, legacy_kind)
SELECT 'spt_' || substr(md5(random()::text || o.id || 'team'), 1, 16), o.id, 'team', 'Team space', 'Team spaces', 1, NULL, true, 'icon', 'shelf', 'private', 1, '{pages,members,updated}', 'team'
FROM organisations o;

INSERT INTO space_types (id, organisation_id, key, singular, plural, position, rail_cap, go_letters, look, default_visibility, graph_slot, columns, legacy_kind, link_app, link_record_type, for_one_party)
SELECT 'spt_' || substr(md5(random()::text || o.id || 'client'), 1, 16), o.id, 'clients', 'Client', 'Clients', 2, 6, false, 'face', 'org', 2, '{record,pages,rooms,updated}', 'client', 'fennec', 'company', true
FROM organisations o;

-- Only where one exists: placed first, where the old order put company spaces.
INSERT INTO space_types (id, organisation_id, key, singular, plural, position, rail_cap, go_letters, look, icon, default_visibility, graph_slot, columns, legacy_kind)
SELECT 'spt_' || substr(md5(random()::text || o.id || 'company'), 1, 16), o.id, 'company', 'Company space', 'Company spaces', 0, NULL, true, 'icon', 'shelf', 'org', 1, '{pages,members,updated}', 'company'
FROM organisations o
WHERE EXISTS (SELECT 1 FROM spaces s WHERE s.organisation_id = o.id AND s.kind = 'company');

-- ── 2. Spaces take a type ───────────────────────────────────────────────────────────────────────

ALTER TABLE spaces DROP CONSTRAINT spaces_fennec_made_client;
ALTER TABLE spaces DROP CONSTRAINT spaces_fennec_company_is_client;
ALTER TABLE spaces DROP CONSTRAINT spaces_kind_check;
DROP INDEX spaces_fennec_company_idx;

ALTER TABLE spaces RENAME COLUMN fennec_company_id TO linked_record_id;
ALTER TABLE spaces
  ADD COLUMN type_id text,
  ADD COLUMN icon text CHECK (icon ~ '^[a-z][a-z0-9-]{0,39}$'),
  ADD COLUMN emoji text CHECK (octet_length(emoji) BETWEEN 1 AND 64),
  ADD COLUMN hue text CHECK (hue IN ('azure','jade','rose','bronze','green'));

UPDATE spaces s SET type_id = t.id, kind = 'shared'
FROM space_types t
WHERE t.organisation_id = s.organisation_id AND t.legacy_kind = s.kind AND s.kind IN ('team','company','client');

UPDATE spaces s SET type_id = t.id
FROM space_types t
WHERE t.organisation_id = s.organisation_id AND t.legacy_kind = 'team' AND s.kind = 'mirrored';

ALTER TABLE spaces
  ADD CONSTRAINT spaces_kind_check CHECK (kind IN ('personal','shared','mirrored')),
  ADD CONSTRAINT spaces_typed CHECK ((kind = 'personal') = (type_id IS NULL)),
  ADD CONSTRAINT spaces_type_fk FOREIGN KEY (organisation_id, type_id) REFERENCES space_types (organisation_id, id),
  ADD CONSTRAINT spaces_one_look CHECK (icon IS NULL OR emoji IS NULL),
  ADD CONSTRAINT spaces_linked_record_shape CHECK (linked_record_id IS NULL OR (type_id IS NOT NULL AND length(linked_record_id) BETWEEN 1 AND 200)),
  -- A space Fennec's events make is a shared space, made by nobody (was: a client space, 0022).
  ADD CONSTRAINT spaces_fennec_made_shared CHECK (created_channel <> 'fennec' OR (kind = 'shared' AND created_by IS NULL));

CREATE UNIQUE INDEX spaces_linked_record_idx ON spaces (organisation_id, type_id, linked_record_id) WHERE linked_record_id IS NOT NULL;
CREATE INDEX spaces_type_idx ON spaces (organisation_id, type_id);

-- ── 3. A space's logo ───────────────────────────────────────────────────────────────────────────

CREATE TABLE space_logos (
  organisation_id  text NOT NULL,
  space_id         text NOT NULL,
  source           text NOT NULL CHECK (source IN ('upload','record')),
  bytes            bytea NOT NULL,
  type             text NOT NULL CHECK (type IN ('image/png','image/jpeg','image/webp')),
  sha256           text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, source),
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id) ON DELETE CASCADE
);

-- ── 4. Pins ─────────────────────────────────────────────────────────────────────────────────────

CREATE TABLE space_pins (
  organisation_id  text NOT NULL,
  user_id          text NOT NULL,
  space_id         text NOT NULL,
  pinned_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, space_id),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id) ON DELETE CASCADE
);

-- ── 5. Receipts for define_space_type ───────────────────────────────────────────────────────────

CREATE TABLE space_type_receipts (
  organisation_id  text NOT NULL,
  actor_id         text NOT NULL,
  idempotency_key  text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  type_id          text NOT NULL,
  request_hash     text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, actor_id, idempotency_key),
  FOREIGN KEY (organisation_id, actor_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, type_id) REFERENCES space_types (organisation_id, id) ON DELETE CASCADE
);
