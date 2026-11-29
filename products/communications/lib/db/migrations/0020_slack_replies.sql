-- Slack, slice 3: replying from the thread
-- (docs/superpowers/specs/2026-10-21-culpeo-slack-design.md §5.2, §5.4, §12).
--
-- Slices 1 and 2 were outbound only. This is the first time something a person types in
-- Slack reaches a visitor, so three things arrive together: the inbox's own switch for it,
-- the link between a Slack account and a Culpeo one, and a label on every message saying
-- where it came from.

-- The inbox's switch. 'visitor' relays an unprefixed message to the customer and keeps a
-- `note:` one internal; 'note' is the mirror of that, for a channel wider than the people
-- who answer.
--
-- DEPARTURE FROM §13, deliberate: the default is 'off', not 'visitor'. §13's assumption is
-- about what an unprefixed message means once replies are on, and it holds. But this column
-- lands on installs whose threads already exist, and a default that arrives by upgrading is
-- a feature nobody consented to (AGENTS.md says exactly this about origin variables). With
-- 'visitor' as the column default, the first staff member to type in an existing thread
-- after this migration would message a customer who was never told that was possible.
-- Settings offers 'visitor' as the selected choice when an administrator turns it on.
alter table slack_inbox_settings
  add column thread_replies text not null default 'off'
    check (thread_replies in ('off', 'visitor', 'note'));

-- Which Culpeo account a Slack account is. Written on the author's first relayed message
-- (audit `slack_user_linked`), and dropped when their Slack email changes or the Culpeo
-- account is deactivated, so the next message re-resolves rather than trusting a stale row.
--
-- Keyed per connection: replacing the workspace must not leave another workspace's user ids
-- mapped to local accounts, and 0018's disconnect already cascades from slack_connections.
create table slack_user_links (
  connection_id uuid not null references slack_connections(id) on delete cascade,
  slack_user_id text not null check (slack_user_id ~ '^[UW][A-Z0-9]{2,30}$'),
  user_id uuid not null references users(id) on delete cascade,
  -- The address the match was made on, normalised. Kept so a changed Slack email is
  -- detectable without a second users.info round trip.
  email text not null check (char_length(email) between 3 and 320),
  linked_at timestamptz not null default now(),
  primary key (connection_id, slack_user_id)
);
-- One Slack account per Culpeo account per workspace: two Slack users must not both relay
-- as the same operator, or the audit trail stops naming who actually wrote a reply.
create unique index slack_user_links_user_idx on slack_user_links (connection_id, user_id);

-- Where a message came from. 'culpeo' is every message written in this product, including
-- every one that already exists; 'slack' is a staff reply or note relayed from a thread.
--
-- Load-bearing beyond display (§9.4): Slack-originated text must never reach a model, and
-- this column is what the prompt builders read to replace its body with a fixed line. It is
-- also what exports and MCP label, so an operator's own tooling can exclude it.
alter table messages
  add column source text not null default 'culpeo' check (source in ('culpeo', 'slack'));
-- Only staff messages can come from Slack: a visitor's message and the agent's own replies
-- have no Slack path, and a row claiming otherwise would make the §9.4 exclusion lie.
alter table messages
  add constraint messages_slack_source check (source = 'culpeo' or kind in ('outgoing', 'note'));

-- Slice 2 kept echoes only. A thread reply, an edit or delete of a relayed message, and a
-- button click are now kept too; everything else is still acknowledged and not stored.
alter table slack_inbound
  drop constraint slack_inbound_kind_check,
  add constraint slack_inbound_kind_check check (kind in ('echo', 'reply', 'edit', 'delete', 'click'));
