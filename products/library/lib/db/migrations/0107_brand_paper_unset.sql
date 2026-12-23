-- Library, 0107: a brand's paper size can be unset. It was NOT NULL DEFAULT 'A4', so a size a manager chose could not
-- be told from the default: uploading a logo or renaming the brand made a row that read A4, and a PDF never fell
-- through to the company's paper from Foxden Admin (lib/render/company-brand.ts). Null now means "not chosen": the
-- company's paper while Admin is connected and holds one, else A4. Existing rows keep the size they have.

ALTER TABLE brands ALTER COLUMN paper DROP DEFAULT;
ALTER TABLE brands ALTER COLUMN paper DROP NOT NULL;
