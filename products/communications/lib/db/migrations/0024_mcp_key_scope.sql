-- A personal key now says what it may reach: `read` or `full`.
--
-- `/api/mcp` authenticates with a personal key and was read-only until 27 October 2026, when the
-- same credential gained forty-one tools, writes among them: `conversations.message.send` puts
-- words on a visitor's screen and, through the connectors, on a customer's phone. So every key
-- minted before that day silently gained the power to message customers — somebody who created
-- one for a dashboard or a script was suddenly holding far more than they asked for. That is a
-- privilege escalation by upgrade, and this column is what ends it.
--
-- `default 'read'` is the whole point and the reason the column is not nullable: every row that
-- already exists becomes `read` as this migration lands, so no credential gains power by the
-- change arriving. The default stays on the column afterwards for the same reason — an insert
-- that says nothing about scope gets the weaker one.
--
-- A key that is meant to write is minted again with `READ_KEY_SCOPE=full`; nothing promotes an
-- existing one, because a promotion nobody asked for is exactly what this is undoing.
alter table read_keys
  add column scope text not null default 'read'
  constraint read_keys_scope_check check (scope in ('read', 'full'));
