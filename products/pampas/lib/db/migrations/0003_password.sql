-- Pampas Forms — 0003: shared form password gate (spec §9). Normative; drizzle mirrors it.

ALTER TABLE forms ADD COLUMN password_hash text;
