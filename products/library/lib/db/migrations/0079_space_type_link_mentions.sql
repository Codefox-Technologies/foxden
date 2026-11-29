-- Library, 0079: what a write over MCP does with the known pages its text names without a link (hardening pass H18,
-- "the MCP surface links as it writes"; lib/mcp/link-feedback.ts, lib/links/mentions.ts). Self-contained: one column
-- on space_types (0043) and its check; nothing else changes, and no row is rewritten.
--
-- - `link_mentions`: what a save_page or edit_page in a space of the type does when the caller did not pass its own
--   `link_mentions`. `off`: the answer says what the text links and which links name no page yet, and nothing more.
--   `suggest`: it also lists the known pages the text names as plain words, each with the exact [[link]] to write.
--   `on`: those mentions are linked in the same save, as an AI write like any other (marked, in the session,
--   revertible, a proposal where the space takes AI edits as proposals). NULL reads as `suggest`, what every type
--   0079 finds has and what a new one starts with, so an upgrade changes no text anyone writes; only the answer
--   grows. Raising it to `on` lets AI change more text, so over MCP it is a person's (lib/mcp/space-types.ts,
--   lib/setup/apply.ts), as `agents` (0049) is.

ALTER TABLE space_types ADD COLUMN link_mentions text;
ALTER TABLE space_types ADD CONSTRAINT space_types_link_mentions_check CHECK (link_mentions IS NULL OR link_mentions IN ('off', 'suggest', 'on'));
