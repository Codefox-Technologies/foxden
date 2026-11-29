-- The website widget: per-inbox copy, appearance and the origins allowed to embed it (null title/accent inherit the
-- instance name and the product accent), plus the visitor's last-seen point that the unread count is computed from.
create table embed_settings (
  inbox_id uuid primary key references inboxes(id) on delete cascade,
  revision integer not null default 1,
  allowed_origins text[] not null default '{}',
  title text check (title is null or length(title) between 1 and 60),
  greeting text not null default 'Let’s talk.' check (length(greeting) between 1 and 120),
  intro_heading text not null default 'How can we help?' check (length(intro_heading) between 1 and 80),
  intro_body text not null default 'Introduce yourself, then send a message. You can return to this conversation in this browser.' check (length(intro_body) between 1 and 300),
  start_label text not null default 'Start conversation' check (length(start_label) between 1 and 40),
  waiting_line text not null default 'Your message is with the team. Replies appear here.' check (length(waiting_line) between 1 and 160),
  resolved_line text not null default 'Conversation resolved. Send a message to reopen it.' check (length(resolved_line) between 1 and 160),
  working_line text not null default 'The agent is preparing a reply…' check (length(working_line) between 1 and 160),
  email_field text not null default 'optional' check (email_field in ('optional', 'required', 'hidden')),
  accent text check (accent is null or accent ~ '^#[0-9A-F]{6}$'),
  launcher_position text not null default 'right' check (launcher_position in ('right', 'left')),
  mark_image text check (mark_image is null or length(mark_image) <= 360000),
  updated_at timestamptz not null default now()
);

alter table visitor_sessions add column last_seen_at timestamptz;
