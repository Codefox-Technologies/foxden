-- 0035_conversation_tags: short labels staff put on a conversation ("billing", "refund", "vip").
--
-- Stored already normalised (`normaliseTag` in lib/domain/staff.ts: trimmed, lower-case, runs of spaces made one),
-- so "Billing " and "billing" are one tag and the primary key is what refuses a repeat. The ten-per-conversation cap
-- is the service's, counted under the conversation's row lock. There is no tag table of its own: a tag exists while
-- some conversation carries it, which is all the inbox's suggestions and the list's filter read. Deleting a
-- conversation deletes its tags.
create table if not exists conversation_tags (
  conversation_id uuid not null references conversations(id) on delete cascade,
  tag text not null check (tag = lower(btrim(tag)) and char_length(tag) between 1 and 32),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (conversation_id, tag)
);

create index if not exists conversation_tags_tag_idx on conversation_tags (tag);
