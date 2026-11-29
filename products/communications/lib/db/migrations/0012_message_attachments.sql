-- Pasted-image attachments on a message. Uploaded and inserted in the same
-- transaction as the message itself (never before it), so a message row
-- never references an attachment that failed to write: no orphan-cleanup
-- job is needed. The bytes live in the local write-once object store
-- (STORAGE_DIR); this row is only the pointer.
create table message_attachments (
  id uuid primary key,
  message_id uuid not null references messages(id) on delete cascade,
  storage_key text not null,
  content_type text not null,
  byte_size integer not null,
  created_at timestamptz not null default now()
);
create index message_attachments_message_idx on message_attachments(message_id);
