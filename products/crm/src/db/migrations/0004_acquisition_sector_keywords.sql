-- 0004_acquisition_sector_keywords: add campaign sector context for curated search terms.

ALTER TABLE acquisition_campaigns ADD COLUMN sector_key text;
ALTER TABLE acquisition_campaigns ADD CONSTRAINT acquisition_campaigns_sector_key_ck CHECK (
  sector_key IS NULL OR sector_key IN (
    'construction_btp',
    'retail_distribution',
    'industrial_production',
    'transport_logistics',
    'hospitality_food_service',
    'real_estate',
    'healthcare',
    'professional_admin_services'
  )
);
