-- Analytics (B2), countries on short links (DESIGN 2A.2, the part that waited for round A's small wins): a click's
-- country is a fourth part of A5's `short_link_click_parts` (the country the address belongs to, looked up in the file on
-- this server and the address dropped; `unknown` when it cannot be placed), unless the link says no (`no_countries`).
ALTER TABLE short_links ADD COLUMN no_countries boolean NOT NULL DEFAULT false;

-- Restates 0431's check with the new part (`lib/areas/migrations.ts`: a later file that redefines a check restates it).
ALTER TABLE short_link_click_parts DROP CONSTRAINT short_link_click_parts_part_check;
ALTER TABLE short_link_click_parts ADD CONSTRAINT short_link_click_parts_part_check CHECK (part IN ('from', 'device', 'via', 'country'));
