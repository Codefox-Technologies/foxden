-- 0043_growth_handover: a public mention handed over from the marketing product's inbox opens a conversation here
-- (packages/shared/src/contracts/growth-culpeo.ts). This is the hand-over's once-key: the mention's id in that product
-- and the conversation it opened, so the same mention asked again answers the same conversation and never a second.
-- The row goes with its conversation (a visitor erased, an inbox deleted).
create table growth_handovers (
  mention_id text primary key check (char_length(mention_id) between 1 and 120),
  conversation_id uuid not null references conversations(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index growth_handovers_conversation_idx on growth_handovers (conversation_id);

-- The same pair asks whether an address has a conversation that is not resolved, before a marketing email goes to it:
-- by address, so the read needs an index a contact list never had.
create index if not exists contacts_email_idx on contacts (email) where email is not null;

-- A hand-over arrives with a private note saying who handed it over and where the person wrote. Its author is a
-- person in the other product, who may have no account here, so a note may now stand without a staff user (its
-- `author_name` still says who). The rest of `messages_check` is 0023's, unchanged: an incoming message is never a
-- staff user's, and an outgoing one without a user is the agent's.
alter table messages
  drop constraint messages_check,
  add constraint messages_check check (
    (kind = 'incoming' and author_user_id is null)
    or (kind in ('outgoing', 'note') and author_user_id is not null and visitor_session_id is null)
    or (kind = 'outgoing' and author_user_id is null and visitor_session_id is null and agent_authored)
    or (kind = 'note' and author_user_id is null and visitor_session_id is null and not agent_authored)
  );
