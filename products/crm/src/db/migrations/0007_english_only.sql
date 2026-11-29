-- 0007_english_only: the CRM is single-language English. Old trilingual
-- templates are removed (db:seed reinstalls the English set, rewritten
-- around the Prototype Audit offer); contact language is coerced to en.
-- emails.template_id is ON DELETE SET NULL, so sent-mail history keeps
-- its rendered subject/body.

DELETE FROM email_templates;
UPDATE contacts SET preferred_language = 'en';
ALTER TABLE contacts ALTER COLUMN preferred_language SET DEFAULT 'en';
UPDATE pipeline_stages SET name = 'Won' WHERE slug = 'won' AND name = 'Won (Build/Run)';
