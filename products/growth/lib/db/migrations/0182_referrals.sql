-- Referrals (the feedback area, lib/feedback/): a programme over a subscribe form that confirms addresses, each contact's
-- own signed link to it (nothing stored for the link), and the referrals its sign-ups make. Growth records who is owed
-- what; the company gives the reward itself. "Waiting to confirm" and "never confirmed" are read from the sign-up.

CREATE TABLE referral_programs (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT referral_programs_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  form_id text NOT NULL REFERENCES forms(id),
  referrer_reward text NOT NULL CONSTRAINT referral_programs_reward_check CHECK (length(btrim(referrer_reward)) BETWEEN 1 AND 120),
  -- What the friend is offered, on the sign-up page; recorded as owed too when the programme says so.
  friend_offer text NOT NULL DEFAULT '' CONSTRAINT referral_programs_offer_check CHECK (length(friend_offer) <= 160),
  record_friend_reward boolean NOT NULL DEFAULT false,
  -- Per referrer: the most rewards (null: no limit); counted referrals through one link in a day before one waits for a
  -- person (null: never).
  max_rewards integer CONSTRAINT referral_programs_max_check CHECK (max_rewards BETWEEN 1 AND 1000),
  hold_after integer CONSTRAINT referral_programs_hold_check CHECK (hold_after BETWEEN 1 AND 100),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CONSTRAINT referral_programs_friend CHECK (NOT record_friend_reward OR friend_offer <> '')
);

CREATE TABLE referrals (
  id text PRIMARY KEY,
  program_id text NOT NULL REFERENCES referral_programs(id),
  referrer_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  friend_id text REFERENCES contacts(id) ON DELETE SET NULL,
  signup_id text UNIQUE REFERENCES form_signups(id) ON DELETE SET NULL,
  -- The friend was a contact before this sign-up.
  known boolean NOT NULL,
  state text NOT NULL CONSTRAINT referrals_state_check CHECK (state IN ('pending', 'counted', 'not_counted', 'held')),
  reason text CONSTRAINT referrals_reason_check CHECK (reason IN ('self', 'known', 'cap', 'closed', 'burst', 'judged')),
  reward text CONSTRAINT referrals_reward_check CHECK (reward IN ('owed', 'given', 'withheld')),
  -- The reward's words as they were when it counted.
  reward_words text,
  friend_reward text CONSTRAINT referrals_friend_reward_check CHECK (friend_reward IN ('owed', 'given', 'withheld')),
  friend_reward_words text,
  reward_note text CONSTRAINT referrals_reward_note_check CHECK (length(reward_note) <= 300),
  reward_by text REFERENCES users(id) ON DELETE SET NULL,
  reward_at timestamptz,
  friend_reward_note text CONSTRAINT referrals_friend_note_check CHECK (length(friend_reward_note) <= 300),
  friend_reward_by text REFERENCES users(id) ON DELETE SET NULL,
  friend_reward_at timestamptz,
  decided_by text REFERENCES users(id) ON DELETE SET NULL,
  decided_note text CONSTRAINT referrals_decided_note_check CHECK (length(decided_note) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  counted_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT referrals_reward_when_counted CHECK ((state = 'counted') = (reward IS NOT NULL))
);
CREATE INDEX referrals_program_idx ON referrals (program_id, created_at DESC, id DESC);
CREATE INDEX referrals_referrer_idx ON referrals (referrer_id, program_id, state, counted_at);
CREATE INDEX referrals_owed_idx ON referrals (counted_at) WHERE reward = 'owed' OR friend_reward = 'owed';
CREATE INDEX referrals_held_idx ON referrals (created_at) WHERE state = 'held';
