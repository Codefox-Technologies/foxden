-- The visitor-facing words that were still fixed in code: per-key overrides over the defaults declared in
-- lib/embed/copy.ts. An empty object means every default; the key list and lengths are validated by the service.
alter table embed_settings add column copy jsonb not null default '{}'::jsonb;
