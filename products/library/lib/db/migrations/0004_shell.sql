-- Library, 0004: client spaces, and what the app shell's screens keep for each person (§7.1): their
-- favourite pages, the pages they visited last, and the one-time links an admin hands a person to set
-- their password (standalone sign-in, §8.5).

-- ---------------------------------------------------------------------------------------------
-- Client spaces (founder, 30 Oct 2026): every client gets one, holding everything about that client,
-- and its data room will later be a view of it. A client space may name the Fennec company it is for,
-- and one Fennec company has at most one client space in an organisation. It starts on the `org` rung
-- (as a Fennec company is visible to the organisation); its managers narrow it like any space.

ALTER TABLE spaces DROP CONSTRAINT spaces_kind_check;
ALTER TABLE spaces ADD CONSTRAINT spaces_kind_check CHECK (kind IN ('personal','team','company','mirrored','client'));
ALTER TABLE spaces ADD COLUMN fennec_company_id text;
ALTER TABLE spaces ADD CONSTRAINT spaces_fennec_company_is_client CHECK (fennec_company_id IS NULL OR kind = 'client');
CREATE UNIQUE INDEX spaces_fennec_company_idx ON spaces (organisation_id, fennec_company_id) WHERE fennec_company_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- A person's own marks on pages.
--
-- Favourites and visits are a person's own and say nothing about access: every read joins them back
-- to a page in a space the reader can read (lib/pages/queries.ts), so a favourite of a page in a space
-- they have since left is never listed, named or counted. When the trash finally removes a page
-- (§7.1), its favourites and visits go with it.

CREATE TABLE favourites (
  organisation_id  text NOT NULL,
  user_id          text NOT NULL,
  page_id          text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, page_id),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE
);

-- One row per person and page, its time moved on each visit: recents is the newest few.
CREATE TABLE page_visits (
  organisation_id  text NOT NULL,
  user_id          text NOT NULL,
  page_id          text NOT NULL,
  visited_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, page_id),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX page_visits_recent_idx ON page_visits (user_id, visited_at DESC);

-- A set-your-password link: the row holds only the token's digest, and a link works once, before it
-- expires. Making a new one for a person retires their older ones (lib/auth/password-links.ts).
CREATE TABLE password_links (
  id               text PRIMARY KEY,                             -- sha256 hex of the token
  organisation_id  text NOT NULL,
  user_id          text NOT NULL,
  created_by       text,
  expires_at       timestamptz NOT NULL,
  used_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, created_by) REFERENCES users (organisation_id, id)
);
CREATE INDEX password_links_user_idx ON password_links (user_id);
