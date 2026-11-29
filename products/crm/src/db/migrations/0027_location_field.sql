-- Go-live (Bastian): a free-text location/region ("Europe", "UK", "USA", "South
-- Africa", …) on each Lead, Contact, Company and Opportunity, so every record
-- names the region it's based in. Denormalized per the go-live spec — each entity
-- carries its own value rather than inheriting from the company.
ALTER TABLE leads     ADD COLUMN IF NOT EXISTS location text;
ALTER TABLE contacts  ADD COLUMN IF NOT EXISTS location text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS location text;
ALTER TABLE deals     ADD COLUMN IF NOT EXISTS location text;
