-- Who a partner's commission pool is split between is the team's (PART-06;
-- Corwin, 25 Oct: the last day of the configuration plan). The share a new deal
-- suggests is the pool split equally between the people partner_pool_split
-- names: the partner only (the product default for a fresh install), the
-- partner and its owner, or those two and the head of sales.
--
-- Until now every instance split it Codefox's way (Bastian's decisions #3 and
-- #5): in two when the partner's owner is an admin, in three otherwise. So the
-- running instances keep that rule, written as data under "a brand exists"
-- (Decision 10: a value that keeps what any running instance already does,
-- as 0138 did for the pool itself); an instance that set its own keeps it.
-- Only the suggestion follows the setting: a share agreed on a deal keeps its
-- number, so no total moves.
--
-- To undo on a test database: DELETE FROM app_settings WHERE key =
-- 'partner_pool_split'. Production rolls back the image.
INSERT INTO app_settings (key, value)
SELECT 'partner_pool_split', 'partner_owner_and_head_of_sales'
WHERE EXISTS (SELECT 1 FROM brands)
ON CONFLICT (key) DO NOTHING;
