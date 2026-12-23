-- Posting by hand (the owner's addition, 6 Dec 2026): "I'll post it myself". A target posted by hand sends nothing out of
-- Growth; at its time its person (the owner of a person's own account, the managers for the company's) is told, and
-- marks it posted, with the live post's link when they have it.
--
-- An account posted to only by hand (a network no route reaches, named by the person) has the route 'manual'.
ALTER TABLE social_accounts DROP CONSTRAINT social_accounts_route_check;
ALTER TABLE social_accounts ADD CONSTRAINT social_accounts_route_check CHECK (route IN ('direct', 'service', 'fake', 'manual'));

-- The accounts a post goes to by hand although Growth could post to them.
ALTER TABLE posts ADD COLUMN by_hand text[] NOT NULL DEFAULT '{}'::text[];

-- A target due by hand waits as 'by_hand' until a person marks it posted (then 'published').
ALTER TABLE post_targets DROP CONSTRAINT post_targets_state_check;
ALTER TABLE post_targets ADD CONSTRAINT post_targets_state_check CHECK (state IN ('queued', 'publishing', 'published', 'failed', 'unknown', 'skipped', 'by_hand'));
ALTER TABLE post_targets ADD COLUMN marked_by text REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE post_targets ADD COLUMN marked_at timestamptz;
