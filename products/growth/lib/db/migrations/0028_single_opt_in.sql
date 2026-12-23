-- Single opt-in is the default for a new sign-up form (the defaults pass, 5 Dec 2026), as Mailchimp, listmonk and
-- Mautic ship it: a sign-up subscribes the address at once. Confirming by email is one switch per form, and
-- `forms_confirm_default` is the workspace's default for every new form (Settings, Sending; `set_forms_default`), off.
-- Every form made before this keeps what it has.
--
-- Single opt-in subscribes an address, it does not prove it. What waited for the confirming click as proof waits on a
-- single opt-in sign-up for a click in an email of Growth's own sent to that address after it, within the confirmation
-- link's week (`proof_until`): filling or changing details of a contact that was already here (`fill_waits`), joining
-- a remembered browser to such a contact, and a yes to ads. `proven_at` is when the address's owner proved it (their
-- confirming click, or that click in an email); a sign-up confirmed by email before this was proven then.

ALTER TABLE forms ALTER COLUMN confirm SET DEFAULT false;
ALTER TABLE instance_settings ADD COLUMN forms_confirm_default boolean NOT NULL DEFAULT false;
ALTER TABLE form_signups
  ADD COLUMN proven_at timestamptz,
  ADD COLUMN proof_until timestamptz,
  ADD COLUMN fill_waits boolean NOT NULL DEFAULT false;
UPDATE form_signups SET proven_at = confirmed_at WHERE state = 'confirmed' AND evidence->>'confirmation' = 'email';
CREATE INDEX form_signups_proof_idx ON form_signups (contact_id) WHERE proof_until IS NOT NULL;
