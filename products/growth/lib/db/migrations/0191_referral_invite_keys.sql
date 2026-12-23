-- Referral invitations, after the defaults review (L9). The friend key is an HMAC of the mailbox under the app's secret
-- (lib/feedback/invites.ts; the re-read's nit, edited in place: this file is on no branch but this pass's), so it is
-- no plain digest of an address. An invitation outlives its referrer's erase (its referrer becomes null), so "once per
-- programme, ever" survives it. A person erased leaves their key in `referral_invite_never`, and no referrer can invite
-- them again.

CREATE TABLE referral_invite_never (
  friend_key text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE referral_invites ALTER COLUMN referrer_id DROP NOT NULL;
ALTER TABLE referral_invites DROP CONSTRAINT referral_invites_referrer_id_fkey;
ALTER TABLE referral_invites ADD CONSTRAINT referral_invites_referrer_id_fkey FOREIGN KEY (referrer_id) REFERENCES contacts(id) ON DELETE SET NULL;
