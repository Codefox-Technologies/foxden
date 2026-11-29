-- Policy audit: an inbox-level event has no conversation, so the audit row carries the inbox instead.
alter table audit_events alter column conversation_id drop not null;
alter table audit_events add column inbox_id uuid references inboxes(id) on delete cascade;
create index audit_events_inbox_idx on audit_events(inbox_id, created_at desc) where inbox_id is not null;
