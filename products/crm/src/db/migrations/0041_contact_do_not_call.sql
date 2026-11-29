-- Do-Not-Call hard flag (Bastian, 2026-08-12). A durable, structured flag on the
-- contact — not just a scroll-away timeline note — so any dialer / click-to-call
-- surface can refuse to call. Set true when Lusha reports the mobile as
-- Do-Not-Call, or by a rep by hand. Enrichment only ever *sets* it true and never
-- clears a human's flag; a rep can toggle it either way. Nullable-free with a
-- false default so every existing contact is callable until told otherwise.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS do_not_call boolean NOT NULL DEFAULT false;
