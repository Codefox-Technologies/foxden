-- Outreach (round B, B6, lane A, step A2, 6 Dec 2026): the DKIM selector an outreach domain's mail is signed with.
-- Blank, the check tries Google's (`google`) and Microsoft's (`selector1`, `selector2`); another mail service signs under
-- one it names, which a manager types on Settings, Outreach (`lib/outbound/domains.ts`).
ALTER TABLE outreach_domains
  ADD COLUMN dkim_selector text CONSTRAINT outreach_domains_dkim_selector_check CHECK (dkim_selector ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$' AND char_length(dkim_selector) <= 63);
