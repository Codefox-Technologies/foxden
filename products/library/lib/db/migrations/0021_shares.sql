-- Library, 0021: shares (docs/2026-10-30-library-design.md §8.4, §16; products/library/docs/shares.md).
-- A page shared beyond its space without moving it: with a colleague, with someone outside by email,
-- or by a link. What a share reaches is decided by the delivery boundary (lib/outsiders/deliver.ts),
-- never by these rows alone.
--
-- 1. **A space's "allow outside sharing".** Off until one of its managers switches it on; without it no
--    email share and no link is made on its pages. A colleague share needs no such switch.
-- 2. **`shares`.** One row per share. Each pins a version, except a link that follows the latest
--    (`follows_latest`, with no version). A colleague's share names the person; an outsider's names the
--    address it is bound to and always verifies it; a link may have a password (hashed by the shared
--    argon2id, `@codefox/shared/auth/password.ts`) and may ask for verification. A link's token is never
--    stored: only its SHA-256, as for frame tokens. Revoking stamps the row and keeps it, with its view
--    log; so does a purge, which withdraws what the share served (`withdrawn_at`). A pinned version that
--    goes (a move without its history, after the move revoked the share) leaves the row with no version,
--    which serves nothing.
-- 3. **`share_views`.** Every view: when, which version, a colleague or a verified address if there is
--    one, and the browser's family. Never an IP address.
-- 4. **`share_sessions`.** An outsider's visit after a password or a code: the cookie holds the token,
--    the row only its digest, bound to one share, until `expires_at`.
-- 5. **`share_codes`.** A six-digit code sent to an address, hashed with a key of the app's secret
--    (a code has too few values for a plain digest), with its tries counted and its life short.
-- 6. **`outsider_attempts`.** What the rate limits count (codes asked for an address or through a link,
--    wrong passwords on a link), by a digest of what they are counted against, never the address itself.

ALTER TABLE spaces ADD COLUMN allow_outside_sharing boolean NOT NULL DEFAULT false;

CREATE TABLE shares (
  id               text PRIMARY KEY,                             -- shr_
  organisation_id  text NOT NULL,
  page_id          text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('member','email','link')),
  version_id       text,                                         -- the pinned version; NULL for a link that follows the latest
  follows_latest   boolean NOT NULL DEFAULT false,
  user_id          text,                                         -- a colleague's share: who
  email            text CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
  token_hash       text UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  password_hash    text,
  verify           boolean NOT NULL DEFAULT false,
  label            text CHECK (length(label) BETWEEN 1 AND 120),
  expires_at       timestamptz,
  created_by       text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  revoked_at       timestamptz,
  revoked_by       text,
  revoked_why      text CHECK (revoked_why IN ('revoked','moved','replaced')),
  withdrawn_at     timestamptz,
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE SET NULL (version_id),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, created_by) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, revoked_by) REFERENCES users (organisation_id, id),
  CONSTRAINT shares_follows_latest_is_a_link CHECK (NOT follows_latest OR (kind = 'link' AND version_id IS NULL)),
  CONSTRAINT shares_kind_shape CHECK (CASE kind
    WHEN 'member' THEN user_id IS NOT NULL AND email IS NULL AND token_hash IS NULL AND password_hash IS NULL AND NOT verify AND label IS NULL
    WHEN 'email'  THEN email IS NOT NULL AND user_id IS NULL AND token_hash IS NOT NULL AND password_hash IS NULL AND verify
    ELSE user_id IS NULL AND email IS NULL AND token_hash IS NOT NULL END),
  CONSTRAINT shares_revoked_says_why CHECK ((revoked_at IS NULL) = (revoked_why IS NULL))
);
CREATE INDEX shares_page_idx ON shares (organisation_id, page_id);
CREATE INDEX shares_member_idx ON shares (organisation_id, user_id) WHERE kind = 'member';
-- One live share per colleague and per address on a page: sharing again replaces it.
CREATE UNIQUE INDEX shares_one_member_idx ON shares (page_id, user_id) WHERE kind = 'member' AND revoked_at IS NULL;
CREATE UNIQUE INDEX shares_one_email_idx ON shares (page_id, email) WHERE kind = 'email' AND revoked_at IS NULL;

CREATE TABLE share_views (
  id               text PRIMARY KEY,                             -- shv_
  organisation_id  text NOT NULL,
  share_id         text NOT NULL,
  version          integer,                                      -- the version it was shown
  viewer_id        text,                                         -- a colleague
  email            text CHECK (email = lower(email)),            -- a verified address
  browser          text NOT NULL CHECK (length(browser) BETWEEN 1 AND 40),
  viewed_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, share_id) REFERENCES shares (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, viewer_id) REFERENCES users (organisation_id, id)
);
CREATE INDEX share_views_share_idx ON share_views (share_id, viewed_at DESC);

CREATE TABLE share_sessions (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),   -- sha256 hex of the cookie's token
  organisation_id  text NOT NULL,
  share_id         text NOT NULL,
  email            text CHECK (email = lower(email)),            -- the address verified in it, if one was
  password_ok      boolean NOT NULL DEFAULT false,
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, share_id) REFERENCES shares (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX share_sessions_expiry_idx ON share_sessions (expires_at);

CREATE TABLE share_codes (
  id               text PRIMARY KEY,                             -- shc_
  organisation_id  text NOT NULL,
  share_id         text NOT NULL,
  email            text NOT NULL CHECK (email = lower(email)),
  code_hash        text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  tries            integer NOT NULL DEFAULT 0 CHECK (tries >= 0),
  expires_at       timestamptz NOT NULL,
  used_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, share_id) REFERENCES shares (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX share_codes_lookup_idx ON share_codes (share_id, email, created_at DESC);
CREATE INDEX share_codes_expiry_idx ON share_codes (expires_at);

CREATE TABLE outsider_attempts (
  kind     text NOT NULL CHECK (kind IN ('code-address','code-link','password')),
  subject  text NOT NULL CHECK (subject ~ '^[0-9a-f]{64}$'),    -- sha256 hex of what it is counted against
  at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outsider_attempts_idx ON outsider_attempts (kind, subject, at);
