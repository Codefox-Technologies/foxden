-- 0032_embed_allowed_origins: which origins may frame the signing page.
--
-- Embedded signing lets a customer's own app show /sign/* in an iframe. The
-- page sends `Content-Security-Policy: frame-ancestors <these origins>`; an
-- empty list (the default) keeps denying framing everywhere, so nothing an
-- admin has not touched behaves differently. EMBED_ALLOWED_ORIGINS in the
-- environment overrides this column when set. Entries are exact origins,
-- validated by lib/embed/origins.ts before they are written.
ALTER TABLE instance_settings
  ADD COLUMN embed_allowed_origins jsonb NOT NULL DEFAULT '[]'::jsonb;
