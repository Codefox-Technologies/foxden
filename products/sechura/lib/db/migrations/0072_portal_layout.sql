-- Sechura Work, 0072: what clients see, as configuration (lane CFG-PORTAL; items PO1 to PO3, F2).
--
-- 1. `board_portal.layout`: a board's portal layout and words, set by `set_board_portal`'s
--    `layout` (lib/portal/config.ts): the client-facing board name and field labels, the list's
--    columns, the cards' fields, the main status and the board view's status, the fields a linked
--    record shows, the record page's field and section order, and the board's words. Field
--    references are ids, like exposed_field_ids. NULL (every board until someone changes it): the
--    choices the portal made before (lib/portal/layout.ts). Internal: wl_portal has no grant on
--    board_portal.
-- 2. `portal_board.layout`: the part the portal reads, projected by refreshPortalConfig with only
--    exposed, live fields named (the name and labels are projected into portal_board.name and
--    portal_field.name instead). wl_portal reads portal_board whole (0039), so it reads this too;
--    it never holds anything a client may not see. NULL: the defaults.
-- 3. `portal_settings.words`: the workspace's portal words (what the portal is called) and its
--    email copy (an invitation's own paragraph, a sign-off on every portal email), an admin's in
--    the app like the branding beside it. NULL: today's words.
-- 4. `portal_settings.public_brand`: public forms and public views wear the portal's branding
--    (name, logo, accent) instead of the product's. Off until an admin turns it on, so no page
--    changes on upgrade.
--
-- Every column is new and nullable or has a constant default: no table is rewritten.

ALTER TABLE board_portal ADD COLUMN layout jsonb CHECK (layout IS NULL OR jsonb_typeof(layout) = 'object');
ALTER TABLE portal_board ADD COLUMN layout jsonb CHECK (layout IS NULL OR jsonb_typeof(layout) = 'object');
ALTER TABLE portal_settings ADD COLUMN words jsonb CHECK (words IS NULL OR jsonb_typeof(words) = 'object');
ALTER TABLE portal_settings ADD COLUMN public_brand boolean NOT NULL DEFAULT false;
