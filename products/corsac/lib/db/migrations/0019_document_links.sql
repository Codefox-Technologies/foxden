-- 0019_document_links: "anyone with the link can view", for one document.
--
-- A third way to reach a document, beside the ladder (0015) and per-person
-- shares (0018): an unguessable link that grants VIEW to whoever holds it,
-- without signing in. Same plaintext-capability posture as the verification and
-- signing tokens — the token IS the entitlement — with two differences that
-- matter: it is REVOCABLE (drop the token and the URL dies) and it may carry an
-- optional expiry.
--
-- Two nullable columns on `documents`, not a side table, on purpose: one live
-- link per document is the Drive/Notion default, and a per-document capability
-- column is exactly how `verification_token` already lives here. No live link
-- means `link_token` is NULL.
--
-- Derived, not evidence — parity with visibility (0015) and shares (0018): who
-- held a courtesy view link is not part of the signing ceremony, so it is
-- deliberately absent from the document's hash-linked events.
ALTER TABLE documents ADD COLUMN link_token text UNIQUE;
ALTER TABLE documents ADD COLUMN link_expires_at timestamptz;
