-- Referrers may invite friends by email (the defaults pass, 5 Dec 2026), as Viral Loops and ReferralCandy do: from their
-- own invite page (`/i/<token>`, a link only the referrer's email carries, never the link they share) they give a few
-- addresses, and Growth sends each one email in the company's name, naming the referrer, with the referrer's link.
-- `share_only` is the programme's setting that keeps the old way: referrers share their own link only (off).
--
-- One invitation per friend's mailbox per programme, ever (`friend_key`, a digest of the mailbox), and a cap per
-- referrer a day (an abuse limit, lib/feedback/invites.ts): a stranger holding an invite link cannot make Growth mail any
-- address over and over. The address is kept only until its email went; an address on the do-not-mail list, or a
-- contact already, is never mailed.
--
-- Every existing row takes the capable default, as a new one does (the lead's ruling on the defaults review's L3):
-- Growth has shipped to no one, and the owner wants the capable default everywhere. A company that wants the old way
-- turns the switch on.

ALTER TABLE referral_programs ADD COLUMN share_only boolean NOT NULL DEFAULT false;

CREATE TABLE referral_invites (
  id text PRIMARY KEY,
  program_id text NOT NULL REFERENCES referral_programs(id),
  referrer_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  friend_key text NOT NULL,
  email text,
  state text NOT NULL DEFAULT 'queued' CONSTRAINT referral_invites_state_check CHECK (state IN ('queued', 'sent', 'skipped', 'problem')),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  CONSTRAINT referral_invites_once UNIQUE (program_id, friend_key)
);
CREATE INDEX referral_invites_referrer_idx ON referral_invites (referrer_id, created_at);
