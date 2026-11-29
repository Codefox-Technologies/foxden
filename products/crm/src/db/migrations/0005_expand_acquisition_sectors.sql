-- 0005_expand_acquisition_sectors: expand the curated acquisition field catalog.

ALTER TABLE acquisition_campaigns DROP CONSTRAINT acquisition_campaigns_sector_key_ck;
ALTER TABLE acquisition_campaigns ADD CONSTRAINT acquisition_campaigns_sector_key_ck CHECK (
  sector_key IS NULL OR sector_key IN (
    'construction_btp',
    'retail_distribution',
    'industrial_production',
    'transport_logistics',
    'hospitality_food_service',
    'real_estate',
    'healthcare',
    'professional_admin_services',
    'technology_software_digital',
    'banking_finance_insurance',
    'education_training',
    'energy_oil_gas_utilities',
    'agriculture_agrifood',
    'automotive_maintenance',
    'telecommunications',
    'security_cleaning_facility',
    'marketing_communications_ecommerce',
    'consulting_legal_specialized',
    'textile_apparel',
    'beauty_personal_care',
    'environment_waste_water',
    'public_sector',
    'media_creative',
    'import_export_international_trade'
  )
);
