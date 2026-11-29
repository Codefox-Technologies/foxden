-- Library, 0072: a key that only reads (build phase release 4, item 3; design §12; lib/mcp/surface.ts). Self-contained
-- and additive: one column on mcp_keys (0007), and no row is rewritten.
--
-- `read_only`: true for a key made to read and nothing else (an admin ticks "It only reads" when adding an agent on
-- Settings, Organisation). Such a key's tools/list holds only the tools that read, and every other tool refuses it
-- (`read-only-key`), saying what would let it write. Every key that exists is false, as is every key OAuth mints, so an
-- upgrade narrows nobody's key and widens nothing.

ALTER TABLE mcp_keys ADD COLUMN read_only boolean NOT NULL DEFAULT false;
