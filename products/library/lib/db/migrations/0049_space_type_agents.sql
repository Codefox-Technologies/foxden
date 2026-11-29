-- Library, 0049: what AI may do in a space type's spaces (ruling D3 of 6 Nov 2026; lib/spaces/types.ts, `agents`).
-- Self-contained: it adds one column to space_types (0043) and changes no other table.
--
-- A type says it once for all of its spaces, an admin's choice under Settings, Space types:
--
--   write    an MCP edit saves at once wherever its writer may edit, as a version marked as AI that reverts with its
--            session; and the organisation's agents edit every space of the type they can already open, with no
--            member row (a type never lets anyone read a space, and never gives the manage right).
--   suggest  an MCP edit to an existing doc waits as a suggestion a person accepts, and a new page, file or artifact
--            is refused; except in a space whose managers switched on "AI edits save at once"
--            (`spaces.ai_writes_directly`, 0002), where a writer who may edit saves at once, as before.
--   read     AI reads, and never saves or suggests a change.
--
-- An upgrade changes nobody's rights and rewrites no row: every type already here is left NULL, which Library reads as
-- 'suggest' (lib/spaces/types.ts `typeOf`), and that beside each space's own switch is exactly what AI could do until
-- now. The CHECK holds NULL on purpose, for those types. A type made from here on starts on 'write' (a fresh install's
-- starting types among them), the value an admin then keeps or changes.

ALTER TABLE space_types ADD COLUMN agents text CHECK (agents IN ('read', 'suggest', 'write'));
ALTER TABLE space_types ALTER COLUMN agents SET DEFAULT 'write';
