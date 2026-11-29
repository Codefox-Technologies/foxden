-- Library, 0059: what a page is marked, for rooms and agents (build phase release 2, item 2; design §8.6, §11.1).
-- Self-contained: two columns on pages and their check; the one row change is carrying what imports already said.
--
-- Any page can be marked internal or for clients (`audience`), and confidential (`confidential`), by its editors in
-- page info and over MCP (`classify_page`); an agent may only make a page more restricted. A room refuses a page
-- marked internal or confidential, and stops showing one marked so after it was added.
--
-- `audience`: 'internal', 'client', or NULL for a page nobody has marked, which every page a person wrote is. The
-- check lets NULL through on purpose (not marked). `confidential`: true when marked; NULL or false is not. Both are
-- NULL on every page but those an import had called internal, for the client or confidential, so a page nobody
-- marked reads exactly as it did.
--
-- Until now only imports and Fennec said this, in `pages.client_meta` (0010: `audience`, `confidential`), and rooms
-- read it there. Each page keeps that meaning: a page whose client_meta says internal is marked internal, one it calls
-- for the client is marked for clients, and one it says is confidential stays confidential. client_meta itself is
-- untouched, and keeps what the import said.

ALTER TABLE pages
  ADD COLUMN audience text CHECK (audience IN ('internal', 'client')),
  ADD COLUMN confidential boolean;

UPDATE pages SET audience = client_meta ->> 'audience'
 WHERE client_meta ->> 'audience' IN ('internal', 'client');
UPDATE pages SET confidential = true
 WHERE client_meta -> 'confidential' = 'true'::jsonb;
