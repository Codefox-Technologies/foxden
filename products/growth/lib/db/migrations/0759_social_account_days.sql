-- A connected account's followers (and what else its route counts), one row an account a UTC day
-- (lib/social/audience.ts). A day with no reading has no row, or a row with no figures and the reason in `note`: never
-- a zero. A disconnected account's rows are deleted with its post figures; a network's keeping period (LinkedIn's)
-- clears older rows; an account row removed takes its days with it.
CREATE TABLE social_account_days (
  account_id text NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
  day date NOT NULL,
  followers integer CONSTRAINT social_account_days_followers_check CHECK (followers IS NULL OR followers >= 0),
  following integer CONSTRAINT social_account_days_following_check CHECK (following IS NULL OR following >= 0),
  posts integer CONSTRAINT social_account_days_posts_check CHECK (posts IS NULL OR posts >= 0),
  note text CONSTRAINT social_account_days_note_check CHECK (note IS NULL OR char_length(note) <= 500),
  read_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, day),
  CONSTRAINT social_account_days_said CHECK (followers IS NOT NULL OR note IS NOT NULL)
);
