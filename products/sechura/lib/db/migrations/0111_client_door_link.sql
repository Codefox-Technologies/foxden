-- A sign-in link made for somebody who comes from the client door, where a code already reached their address. It is good
-- for two minutes and is not one of the links they may ask for by email in an hour.
ALTER TABLE portal_magic_link DROP CONSTRAINT portal_magic_link_kind_check;
ALTER TABLE portal_magic_link ADD CONSTRAINT portal_magic_link_kind_check CHECK (kind IN ('sign_in','invite','door'));
