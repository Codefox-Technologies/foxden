-- 0041_saved_marks_initials_and_uploads: initials are remembered too, and so is a mark made from a photo.
--
-- INITIALS. 0011 kept one mark per mailbox, the signature. A document that is initialled on every page still
-- made its signer draw their initials each time, so a mailbox now keeps one mark of each kind. Every existing
-- row is a signature. Uniqueness moves from the digest alone to (digest, kind).
--
-- UPLOADS. 0011 refused to keep an uploaded mark, on the grounds that a photo of the signer's own signature
-- cannot be told from a photo of somebody else's. That is true and it protected nothing: a saved mark is only
-- ever offered back to the mailbox that proved itself and saved it, the same person can upload the same photo
-- on every document, and a drawn or typed mark is no more provably their own. All the rule did was make them
-- upload it again each time (decided 11 Nov 2026). The row still records how the mark was made.
--
-- Nothing else about 0011 changes: the same gate (a proved mailbox), the same consent, the same retention.
ALTER TABLE signature_identities ADD COLUMN kind text NOT NULL DEFAULT 'signature';

-- text + CHECK rather than a pg enum, as 0011 did for adopt_mode.
ALTER TABLE signature_identities
  ADD CONSTRAINT signature_identities_kind_valid CHECK (kind IN ('signature', 'initials'));

ALTER TABLE signature_identities DROP CONSTRAINT signature_identities_subject_digest_key;
CREATE UNIQUE INDEX signature_identities_subject_kind_uq ON signature_identities (subject_digest, kind);

ALTER TABLE signature_identities DROP CONSTRAINT signature_identities_mode_valid;
ALTER TABLE signature_identities
  ADD CONSTRAINT signature_identities_mode_valid CHECK (adopt_mode IN ('type', 'draw', 'upload'));
