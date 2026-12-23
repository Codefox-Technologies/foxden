-- Round B's surveys and site capture (B4, DESIGN 8 and 16 F; lib/forms/profile.ts): a sign-up form asks a person it
-- knows the next question, not the same one. Each field's `ask` ("always", "unknown", "from_signup") and `from_signup`
-- live in the form's `fields` (jsonb, read in lib/forms/forms.ts; a field written before reads as "always"). The form
-- keeps how many of its fields that are not "always" it shows at a time: 1 to 5, or null to ask every field every time.

ALTER TABLE forms ADD COLUMN new_at_once smallint
  CONSTRAINT forms_new_at_once_check CHECK (new_at_once IS NULL OR new_at_once BETWEEN 1 AND 5);
