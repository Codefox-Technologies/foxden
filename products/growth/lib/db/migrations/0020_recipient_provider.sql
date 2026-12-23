-- Which mail service, and which account of it, a recipient's first hand-over went to (lib/campaigns/send.ts): a
-- message left in doubt is retried only under the same one, with the same retry key; under another (the box moved
-- from SMTP to Resend, or to another Resend key) it is failed as in doubt, never sent again blind. A kind and a short
-- digest of the key or the server's address: never a key.

ALTER TABLE campaign_recipients ADD COLUMN first_provider text;
