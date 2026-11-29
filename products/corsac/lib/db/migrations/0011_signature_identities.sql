-- 0011_signature_identities: a signer redraws their signature on every single
-- document, because a master adoption's lifetime is one document. `recipients`
-- rows are per-document (`document_id` NOT NULL, ON DELETE CASCADE) and the
-- adopted PNG is keyed `signatures/<recipientId>-<n>.png`, so nothing about an
-- adoption outlives the agreement it was made on. Counterparties here have no
-- account to hang a saved mark on, which is why this is a table and not a
-- column on `users`.
--
-- WHAT IS STORED, AND WHAT IS NOT
--   subject_digest  hmac-sha256(APP_SECRET, lower(trim(email))) — NOT the
--                   address. The pepper is the instance secret, so this table
--                   is not a lookup from email to handwriting even to someone
--                   holding a dump of it; rotating APP_SECRET orphans every
--                   row, which is the intended blast radius.
--   image_key       the stored PNG, in its own namespace, never a per-document
--                   signatures/<recipientId>-<n>.png slot.
--   image_sha256    so a reuse can be proven to have applied THESE bytes.
--   consented_at    NOT NULL: a row cannot exist without the tick that made it.
--   verified_at     when the mailbox was OTP-proved. See the gate below.
--   origin_*        NULL once the originating document is erased; kept only so
--                   a person can be told where their saved mark came from.
--   last_used_at    drives the retention sweep.
--
-- THE GATE, AND WHY IT IS NOT NEGOTIABLE
-- Saving and offering are permitted ONLY inside a ceremony where an OTP has
-- actually been verified for that mailbox. An `email_link` ceremony proves
-- possession of a forwarded URL and nothing else; if link-possession could
-- seed a mark under the real counterparty's digest, the forger's handwriting
-- would then be offered to the genuine signer on every future document on this
-- instance. Possession of a link is not proof of a mailbox.
--
-- GDPR POSITION (stated here, not in a PR comment, because it is the reason
-- this ships at all): a static signature raster carries no stroke dynamics —
-- no pressure, velocity, or timing. It is personal data under Art. 4(1), and
-- it is NOT biometric data under Art. 4(14), because it is not the result of
-- "specific technical processing ... which allow or confirm the unique
-- identification" of a person. So no Art. 9(2) condition is required, and the
-- lawful basis is the signer's own explicit consent, recorded in this table
-- with the version of the wording they agreed to. A person may withdraw by
-- deleting the row, which is a hard DELETE, not a flag.
CREATE TABLE signature_identities (
  id                    text PRIMARY KEY,
  subject_digest        text NOT NULL UNIQUE,
  image_key             text NOT NULL,
  image_sha256          text NOT NULL,
  adopt_mode            text NOT NULL,
  consent_text_version  integer NOT NULL,
  consented_at          timestamptz NOT NULL,
  verified_at           timestamptz NOT NULL,
  origin_document_id    text,
  origin_recipient_id   text,
  last_used_at          timestamptz NOT NULL,
  use_count             integer NOT NULL DEFAULT 0,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- text + CHECK rather than a pg enum, matching 0008: an enum needs its own
-- migration to gain a value, and this one tracks lib/ceremony/adoption-mode.ts.
-- 'upload' is deliberately absent — a photograph of paper is accepted for one
-- document, but it is not offered back on later ones, because we cannot tell a
-- photo of the signer's own signature from a photo of somebody else's.
ALTER TABLE signature_identities
  ADD CONSTRAINT signature_identities_mode_valid CHECK (adopt_mode IN ('type', 'draw'));

-- The retention sweep reads this; it is never used for lookup.
CREATE INDEX signature_identities_last_used_idx ON signature_identities (last_used_at);
