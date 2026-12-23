-- A post doing much better than its account usually does (lib/social/standout.ts). Each published line keeps its
-- figures as they were at an hour, a day, a week and a month after it went, so a post is compared with earlier posts
-- of the same account at the same age. `post_standouts` is the once: one row per post per network, ever.
ALTER TABLE post_targets ADD COLUMN figures_by_age jsonb NOT NULL DEFAULT '{}';

CREATE TABLE post_standouts (
  post_id text NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  network text NOT NULL,
  account_id text NOT NULL REFERENCES social_accounts(id),
  age text NOT NULL CONSTRAINT post_standouts_age_check CHECK (age IN ('1h', '1d', '7d', '30d')),
  figure text NOT NULL,
  value bigint NOT NULL,
  usual numeric(14, 2) NOT NULL,
  earlier integer NOT NULL,
  told_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, network)
);

-- How many times its usual a post reaches before its author is told: a manager's, 0 for off.
CREATE TABLE social_settings (
  id text PRIMARY KEY DEFAULT 'default',
  standout_times numeric(4, 1) NOT NULL DEFAULT 2 CONSTRAINT social_settings_times_check CHECK (standout_times = 0 OR standout_times BETWEEN 1.2 AND 20),
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
