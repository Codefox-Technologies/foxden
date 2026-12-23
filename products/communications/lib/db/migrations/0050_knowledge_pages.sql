-- Culpeo, 0050: a source whose text is a page in Vulpes Library, and a page begun from an answer.
-- `knowledge_pages`: which page a source was read from, when that page had last changed as its text was taken
-- (`read_at`), and what the worker has since heard: it changed (`changed_at`) or Library gives it out no more
-- (`gone_at`). `told` is the last of the two the managers were told, so each is said once.
-- `conversation_pages`: the page a person began in their own space from a conversation nobody's source had covered. The
-- row goes with its conversation; the page is theirs. Additive only.
create table knowledge_pages (
  source_id uuid primary key references knowledge_sources(id) on delete cascade,
  page_id text not null check (char_length(page_id) between 1 and 120),
  url text not null,
  read_at timestamptz not null,
  changed_at timestamptz,
  gone_at timestamptz,
  told text check (told in ('changed', 'gone'))
);
create index knowledge_pages_page_idx on knowledge_pages (page_id);
create table conversation_pages (
  conversation_id uuid primary key references conversations(id) on delete cascade,
  page_id text not null check (char_length(page_id) between 1 and 120),
  title text not null check (char_length(title) between 1 and 300),
  url text not null,
  made_by uuid references users(id) on delete set null,
  made_at timestamptz not null default now()
);
