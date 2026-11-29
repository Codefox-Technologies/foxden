-- 0048_profiles: one profile per person for the whole suite (name and photo), edited on Admin's /profile page.
--
-- A person's name and photo used to be whatever each product stored at sign-in, and a Google or Microsoft sign-in
-- wrote the provider's name over anything set by hand. Now Admin holds one profile, every connected product reads
-- it (`GET /api/feed/people`, `@codefox/shared/contracts/people-profile.ts`) and draws it, and "Your profile" in any
-- product leads to the same page here. Schema of record: `src/db/schema/identity.ts` and `src/db/schema/profile.ts`.
--
--  - `identities.name_chosen`: true once a name was set on purpose (by the person on /profile, or by an owner on
--    People). A provider sign-in then leaves the name alone. False (every existing row) keeps today's behaviour.
--  - `identities.photo_source`: how the person's photo came to be, or NULL while they never chose. NULL is the one
--    state in which a Google sign-in may bring its picture in by itself; 'none' means the person removed theirs,
--    and nothing brings one back but the person.
--  - `identity_photos`: the photo's bytes, in the row like the company logo (0042), because Admin must serve it
--    with no other product installed: one small image (256 KB at most, PNG, JPEG or WebP by its own first bytes).
--    `key` is random and changes with every new photo, so the public address (`/api/people/photo/<key>`) cannot
--    be guessed from an id and stops working the moment the photo is replaced or removed.
--
-- Additive only. Never edit an applied migration; add a new file instead.

ALTER TABLE identities ADD COLUMN name_chosen boolean NOT NULL DEFAULT false;
ALTER TABLE identities ADD COLUMN photo_source text;
ALTER TABLE identities ADD CONSTRAINT identities_photo_source_ck
  CHECK (photo_source IS NULL OR photo_source IN ('upload', 'google', 'microsoft', 'none'));

CREATE TABLE identity_photos (
  identity_id   text PRIMARY KEY REFERENCES identities(id) ON DELETE CASCADE,
  key           text NOT NULL UNIQUE,
  bytes         bytea NOT NULL,
  content_type  text NOT NULL,
  sha256        text NOT NULL,
  source        text NOT NULL,
  -- The provider's own address the photo was fetched from (Google's picture URL), so a sign-in can tell a new
  -- picture from the one already kept. NULL for an upload and for Microsoft, whose photo has no address.
  source_url    text,
  updated_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT identity_photos_key_ck CHECK (key ~ '^[A-Za-z0-9_-]{32,64}$'),
  CONSTRAINT identity_photos_type_ck CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  CONSTRAINT identity_photos_size_ck CHECK (octet_length(bytes) BETWEEN 1 AND 262144),
  CONSTRAINT identity_photos_sha_ck CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT identity_photos_source_ck CHECK (source IN ('upload', 'google', 'microsoft'))
);
