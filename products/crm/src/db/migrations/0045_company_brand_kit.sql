-- Company brand kit (Anselm, daily 2026-08-13): brand DATA on the company —
-- logo / palette / fonts scraped from its website — so Recall/Arctic can pull
-- it over MCP and co-brand meetings. A JSONB document, not columns: the whole
-- kit is consumed as one blob by the generation pipeline.
ALTER TABLE companies ADD COLUMN brand_kit jsonb;
ALTER TABLE companies ADD COLUMN brand_kit_at timestamptz;
