-- 0033_staff_notifications: the bell's feed, one row per staff recipient.
--
-- Written inside the transaction of the event it reports (`lib/domain/notifications.ts`): a new conversation, an
-- assignment, the agent's handoff, a visitor writing again, an @mention in a note. The sentence is a snapshot, so a
-- renamed teammate does not rewrite history; the conversation's subject and inbox name are read live by the feed.
-- Clearing deletes the row (as Corsac's feed does) and anything older than 30 days is pruned when its owner reads.
create table if not exists staff_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  kind text not null,
  conversation_id uuid references conversations(id) on delete cascade,
  inbox_id uuid references inboxes(id) on delete cascade,
  actor_name text,
  text text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);

create index if not exists staff_notifications_user_idx on staff_notifications (user_id, created_at desc);
