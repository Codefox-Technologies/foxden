-- Live ads through Zernio's Ads API (lib/paid/platforms/zernio.ts): one Zernio key per company reaches the ad accounts
-- the company linked at Zernio, on Google Ads, Meta, LinkedIn and Microsoft Advertising, so the company never needs a
-- platform's own approval. The key is a platform app of its own ('zernio', sealed in secret_box as the others are, set
-- by a person on Settings, Ad platforms); a connection made through it holds the key sealed (kind 'service_key'), and
-- each ad account it reaches keeps its own platform ('google', 'meta', 'linkedin' or 'microsoft').

ALTER TABLE ad_platform_apps DROP CONSTRAINT ad_platform_apps_platform_check;
ALTER TABLE ad_platform_apps ADD CONSTRAINT ad_platform_apps_platform_check CHECK (platform IN ('microsoft', 'linkedin', 'meta', 'zernio'));

ALTER TABLE ad_connections DROP CONSTRAINT ad_connections_platform_check;
ALTER TABLE ad_connections ADD CONSTRAINT ad_connections_platform_check CHECK (platform IN ('google', 'meta', 'linkedin', 'microsoft', 'practice', 'zernio'));
ALTER TABLE ad_connections DROP CONSTRAINT ad_connections_kind_check;
ALTER TABLE ad_connections ADD CONSTRAINT ad_connections_kind_check CHECK (kind IN ('sign_in', 'conversions_token', 'service_key'));
