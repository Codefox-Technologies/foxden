-- 0034_staff_notification_preferences: what each person wants from the bell, per topic, and the email it sends.
--
-- One row per person per topic they have changed (`createPreferenceStore` in @codefox/shared): whether the topic
-- reaches their in-app feed, and whether it is emailed at once or not at all. A topic nobody touched is the
-- product's default (`NOTIFICATION_TOPICS` in lib/domain/notification-words.ts: in the feed, no email), so a deploy
-- sends no new mail and a new topic needs no backfill.
create table if not exists staff_notification_preferences (
  user_id uuid not null references users(id) on delete cascade,
  topic text not null,
  inbox boolean not null default true,
  email_when text not null check (email_when in ('now', 'digest', 'off')),
  updated_at timestamptz not null default now(),
  primary key (user_id, topic)
);

-- The email half's outbox. A row is written in the transaction of the event it reports (`notify` in
-- lib/domain/notifications.ts), so a rolled-back change mails nobody. It holds ids and the actor's name only: the
-- address, the subject and whether the person can still see the inbox are read when the worker sends it. A row is
-- claimed once (`sent_at`) and never retried, as a visitor's reply email is; `last_error` is a code, never a
-- provider body. Sent rows are pruned after 30 days.
create table if not exists staff_notification_emails (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  kind text not null,
  conversation_id uuid not null references conversations(id) on delete cascade,
  actor_name text not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text check (last_error ~ '^[a-z0-9_.:-]{1,64}$')
);

create index if not exists staff_notification_emails_due_idx on staff_notification_emails (created_at) where sent_at is null;
create index if not exists staff_notification_emails_recent_idx on staff_notification_emails (user_id, conversation_id, kind, created_at desc);
