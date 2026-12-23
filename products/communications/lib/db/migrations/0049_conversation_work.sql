-- Culpeo, 0049: what became of a conversation's ask. A person makes an item on a work board from a conversation, and
-- the row says so here: the item's id there, the title they gave it, who made it, and when it was finished. `told_at`
-- is the reply sent to the customer after it was finished, or a person's word that they know already. The row goes
-- with its conversation, so erasing a visitor takes it. Additive only.
create table conversation_work (
  id uuid primary key,
  conversation_id uuid not null references conversations(id) on delete cascade,
  item_id text not null check (char_length(item_id) between 1 and 120),
  title text not null check (char_length(title) between 1 and 300),
  url text not null,
  made_by uuid references users(id) on delete set null,
  made_at timestamptz not null default now(),
  done_at timestamptz,
  told_at timestamptz,
  unique (conversation_id, item_id)
);
