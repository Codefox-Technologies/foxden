-- 0037_password_resets: "Forgot your password?" for a password account.
--
-- Running alone, a lost password needed `npm run provision-user` on the box. A person with a password account now
-- asks for a link by email; only the link's sha256 is stored, it works once, for an hour, and using it ends every
-- session the account holds. Additive: one new table, nothing existing changes.
create table if not exists password_resets (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  token_digest text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists password_resets_user_idx on password_resets (user_id);
