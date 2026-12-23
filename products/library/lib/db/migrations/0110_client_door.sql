-- Library, 0110: the client door, one place where somebody at a client signs in with their own address.
--
-- 1. **door_people**: who has been let in, for which client in Fennec, by whom. A row is written only when a colleague
--    presses it on the client's page there; nobody is let in by an address somebody typed. Shut out is a mark, so who
--    could come in, and until when, stays on record.
-- 2. **door_sessions**: a browser that showed an address is its person's. It holds the address, not the client: what it
--    opens is read at every visit from the people let in now, so shutting somebody out ends it at once.
-- 3. **share_codes** carries the door's codes as well as a share's and a room's, so one implementation checks all three.
--
-- Additive. The CHECK is made again without a scan; 0110_client_door_validate.sql checks the rows here.
SET LOCAL lock_timeout = '5s';

CREATE TABLE door_people (
  id                 text PRIMARY KEY,
  organisation_id    text NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  company_id         text NOT NULL,        -- Fennec's
  company_name       text NOT NULL CHECK (length(company_name) BETWEEN 1 AND 300),
  contact_id         text NOT NULL,        -- Fennec's
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
  email              text NOT NULL CHECK (email = lower(email) AND length(email) <= 320),
  let_in_by          text NOT NULL,        -- the colleague's name, as Fennec has it
  let_in_at          timestamptz NOT NULL DEFAULT now(),
  last_in_at         timestamptz,
  shut_out_at        timestamptz,
  shut_out_by        text
);
CREATE UNIQUE INDEX door_people_one_live_idx ON door_people (organisation_id, company_id, email) WHERE shut_out_at IS NULL;
CREATE INDEX door_people_email_idx ON door_people (email) WHERE shut_out_at IS NULL;

CREATE TABLE door_sessions (
  id                 text PRIMARY KEY,     -- the cookie's digest
  organisation_id    text NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  email              text NOT NULL,
  expires_at         timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX door_sessions_email_idx ON door_sessions (organisation_id, email);
CREATE INDEX door_sessions_expires_idx ON door_sessions (expires_at);

ALTER TABLE share_codes ADD COLUMN door boolean;
ALTER TABLE share_codes DROP CONSTRAINT share_codes_one_scope;
ALTER TABLE share_codes ADD CONSTRAINT share_codes_one_scope
  CHECK (num_nonnulls(share_id, room_id, door) = 1 AND door IS NOT FALSE AND (invitee_id IS NULL OR room_id IS NOT NULL)) NOT VALID;
CREATE INDEX share_codes_door_idx ON share_codes (organisation_id, email, created_at DESC) WHERE door;
