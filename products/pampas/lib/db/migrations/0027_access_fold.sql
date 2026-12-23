-- Pampas, 0027: who Admin has removed, remembered across a restart.
--
-- The access list Admin sends is kept in the process's memory, so a Pampas that restarted while Admin was not answering knew
-- nobody was removed and let a removed person's open session in. One row holds the last list it read
-- (packages/shared/src/contracts/access-fold.ts): ids, roles and dates, never a name or an address. Additive only.
\chassis access_fold@1
