-- The sign-in's sealed grant (its credentials and the accounts it reaches) stays on its connect state's row until the
-- chooser uses it, never in a browser cookie (review 1, L1): the cookie carries the state's nonce only. Taken away when
-- the chooser connects.
ALTER TABLE ad_connect_states ADD COLUMN grant_box text;
