-- The won-deals collector reads only the deals the revenue area's mirror changed since its last read (review N4), not
-- every won deal back to 90 days before the start, every ten minutes.
ALTER TABLE ad_conversions ADD COLUMN deals_read_at timestamptz;
