-- An inbound message does not need a visitor session.
--
-- `messages_check` has required, since the beginning, that every `incoming` message carries a
-- `visitor_session_id`. That was exactly right while the web widget was the only way in: a
-- session was the only thing an inbound message could come from, and the constraint said so.
--
-- WhatsApp has no session. A phone number is the identity and it is permanent, so there is
-- nothing to create, resume or expire — `channel_identities` carries it, and
-- `messages.visitor_session_id` is nullable for precisely this case.
--
-- What the constraint still guarantees is the part that was actually protecting something: an
-- `incoming` message is never authored by a staff user. The web path continues to set a
-- session, because it has one; nothing about it changes.
--
-- SEPARATE FROM 0021, where it belongs, for a boring reason worth writing down: 0021 was
-- already applied to two databases by the time this was found, and migrations are
-- checksummed. Editing an applied migration breaks every install that has it — so this is a
-- new file rather than a correction to that one.
alter table messages
  drop constraint messages_check,
  add constraint messages_check check (
    (kind = 'incoming' and author_user_id is null)
    or (kind in ('outgoing', 'note') and author_user_id is not null and visitor_session_id is null)
    or (kind = 'outgoing' and author_user_id is null and visitor_session_id is null and agent_authored)
  );
