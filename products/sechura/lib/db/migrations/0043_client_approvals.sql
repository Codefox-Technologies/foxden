-- Sechura Work, 0043: client approvals (Phase 4 lane CP; PRD §8.5 external approvers, §10.5).
--
-- Two new approver kinds in approval policies (stored in approval_policy_version.definition, no DDL):
--   client  every active contact (principal kind 'client') of the record's client account;
--   email   one address, written in the policy (never read from the record: CP review CP-1). An
--           email approver is NOT a principal: it has no portal account and signs in to nothing.
--
-- So an assignment, a vote and a magic link now name either a principal or an email address,
-- never both. Every existing row names a principal, so every CHECK below holds on it.
--
-- Ruling 52's participant grant reads approval_assignment.principal_id for members, guests and
-- agents only (lib/access/boards.ts): an email row has no principal and a client is never one
-- of those kinds, so neither ever reads a record on the staff path.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written so it can never
-- evaluate to NULL.

ALTER TABLE approval_assignment ALTER COLUMN principal_id DROP NOT NULL;
ALTER TABLE approval_assignment ADD COLUMN email text
  CHECK (email IS NULL OR (email = lower(email) AND char_length(email) BETWEEN 3 AND 320));
ALTER TABLE approval_assignment ADD CONSTRAINT approval_assignment_principal_xor_email
  CHECK ((principal_id IS NULL) = (email IS NOT NULL));
-- Out-of-office delegation is between people (principals) only.
ALTER TABLE approval_assignment ADD CONSTRAINT approval_assignment_delegate_is_principal
  CHECK (delegated_from IS NULL OR principal_id IS NOT NULL);
ALTER TABLE approval_assignment ADD CONSTRAINT approval_assignment_email_uq UNIQUE (approval_id, generation, ordinal, email);

ALTER TABLE approval_vote ALTER COLUMN voter_id DROP NOT NULL;
ALTER TABLE approval_vote ADD COLUMN voter_email text
  CHECK (voter_email IS NULL OR (voter_email = lower(voter_email) AND char_length(voter_email) BETWEEN 3 AND 320));
ALTER TABLE approval_vote ADD CONSTRAINT approval_vote_voter_xor_email
  CHECK ((voter_id IS NULL) = (voter_email IS NOT NULL));
ALTER TABLE approval_vote ADD CONSTRAINT approval_vote_on_behalf_is_principal
  CHECK (on_behalf_of IS NULL OR voter_id IS NOT NULL);
-- One vote per email approver per step, as approval_vote_voter_uq is per principal.
CREATE UNIQUE INDEX approval_vote_email_uq ON approval_vote (approval_id, generation, ordinal, voter_email)
  WHERE decision <> 'comment' AND voter_email IS NOT NULL;
-- `channel` is the voter's channel (§9.2), plus `portal` (decideAsClient) and `link` (a magic
-- link, with via_link). Free text since 0023; the vocabulary lives in lib/core/approvals.

ALTER TABLE approval_link ALTER COLUMN principal_id DROP NOT NULL;
ALTER TABLE approval_link ADD COLUMN email text
  CHECK (email IS NULL OR (email = lower(email) AND char_length(email) BETWEEN 3 AND 320));
ALTER TABLE approval_link ADD CONSTRAINT approval_link_principal_xor_email
  CHECK ((principal_id IS NULL) = (email IS NOT NULL));
-- Revoke, resolution and the per-approver lookups go by approval.
CREATE INDEX approval_link_approval_idx ON approval_link (approval_id, generation);
