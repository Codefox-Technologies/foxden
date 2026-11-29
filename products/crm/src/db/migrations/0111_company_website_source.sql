-- Where a company's website came from. NULL: a person typed or imported it.
-- 'email_domain': Fennec filled it in from its people's work email addresses,
-- so the company page can say so and a person can correct it.
ALTER TABLE companies ADD COLUMN website_source text;
