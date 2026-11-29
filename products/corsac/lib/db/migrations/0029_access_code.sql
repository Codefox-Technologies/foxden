-- 0029_access_code: a third way to authenticate a signer, an access code the
-- sender shares out of band (phone, chat), so holding the inbox is not enough.
--
-- recipients.auth_method is free text, so the new value 'email_link_code' needs
-- no DDL. The code itself lives in a SIDE table, not a column on recipients:
-- recipient rows cross to the browser (builder and dashboard props) and out
-- through the API serializer, and a hash of a 4-character code must never ride
-- along with them. Only the keyed hash is stored, never the code.
--
-- One row per recipient; deleted with the recipient. Attempt counting and
-- lockout reuse otp_codes under the subject 'ac:<signing token>', so no further
-- columns are needed.
CREATE TABLE recipient_access_codes (
  recipient_id text PRIMARY KEY REFERENCES recipients(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  set_at timestamptz NOT NULL DEFAULT now()
);
