-- "Sign in with Codefox" creates staff accounts that have no local password: they sign in through Codefox Admin
-- only. Every password check treats a null hash as a refusal, after the same hash burn an unknown email costs.
alter table users alter column password_hash drop not null;
