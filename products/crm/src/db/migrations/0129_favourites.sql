-- Favourites (Corwin, 20 Oct, after Twenty): the records a person starred from
-- a record page header, at the top of their own sidebar, in the order they
-- dragged them into. Private to that person.
--
-- `record_id` is a lead, contact, company, opportunity or partner id; its
-- prefix (lead_, cnt_, cmp_, dl_, prt_) says which, so there is no type
-- column and no foreign key. A record deleted, or a person archived, is left
-- out when the list is read (modules/favourites), and an archived person
-- brought back comes back with their star.
--
-- A new table takes no lock on any existing one. To undo on a test database:
-- DROP TABLE favourites; production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

CREATE TABLE favourites (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  record_id text NOT NULL CHECK (char_length(record_id) BETWEEN 1 AND 64),
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, record_id)
);
