-- Library, 0110 (its second file): validates the CHECK 0110_client_door.sql made again `NOT VALID`, in a transaction of
-- its own. Every row here is a share's or a room's, which the CHECK allows.
SET LOCAL lock_timeout = '5s';

ALTER TABLE share_codes VALIDATE CONSTRAINT share_codes_one_scope;
