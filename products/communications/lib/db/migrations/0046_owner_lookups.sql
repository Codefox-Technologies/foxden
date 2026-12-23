-- Culpeo, 0046: a conversation whose visitor gave an email waits here until Fennec has said whose client that is, so
-- the person who looks after them hears of it once (lib/domain/owner-notice.ts). One row for each conversation, and
-- `told_at` closes it for good. The row goes with its conversation, so erasing a visitor takes it. Additive only.
create table owner_lookups (
  conversation_id uuid primary key references conversations(id) on delete cascade,
  asked_at timestamptz not null default now(),
  attempts integer not null default 0,
  next_attempt_at timestamptz default now(),
  told_at timestamptz
);
create index owner_lookups_due_idx on owner_lookups (next_attempt_at) where next_attempt_at is not null;
