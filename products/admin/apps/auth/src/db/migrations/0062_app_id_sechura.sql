-- Keep app_id in APP_IDS order. Installing this label grants nobody access.
ALTER TYPE app_id ADD VALUE IF NOT EXISTS 'sechura';
