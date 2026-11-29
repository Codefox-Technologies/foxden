-- 0028_signer_delegation: a signer can hand their part to someone else.
--
-- The sender opts in per document, at send time:
--
--   documents.signers_may_delegate  boolean NOT NULL DEFAULT false
--
-- Off for every existing row, so nothing that was already out for signature
-- gains a door. The ceremony action (lib/ceremony/actions.ts delegateCeremony)
-- replaces the signer's identity ON THE SAME recipients ROW, so the fields,
-- the order and the document's "who is still to sign" arithmetic all stay
-- put. The row therefore needs to say that it has been handed over, for the
-- dashboard timeline (the audit chain holds the full from/to/reason):
--
--   recipients.delegated_at    timestamptz NULL  latest hand-over
--   recipients.delegated_from  text NULL         who held the row before, "Name <email>"
--
-- Both are display state derived from the `recipient_delegated` event, which
-- stays the evidence; neither is read by any guard.
ALTER TABLE documents ADD COLUMN signers_may_delegate boolean NOT NULL DEFAULT false;
ALTER TABLE recipients ADD COLUMN delegated_at timestamptz;
ALTER TABLE recipients ADD COLUMN delegated_from text;
