-- GAmazon map preview: persist geocoded endpoints and the route/weather estimate.
-- Run once in pgAdmin against the logistics database before deploying these files.

ALTER TABLE addresses
    ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;

ALTER TABLE delivery_requests
    ADD COLUMN IF NOT EXISTS route_distance_km NUMERIC(10, 2),
    ADD COLUMN IF NOT EXISTS route_duration_min INTEGER,
    ADD COLUMN IF NOT EXISTS weather_factor NUMERIC(4, 2);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'addresses_latitude_range') THEN
        ALTER TABLE addresses ADD CONSTRAINT addresses_latitude_range
            CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'addresses_longitude_range') THEN
        ALTER TABLE addresses ADD CONSTRAINT addresses_longitude_range
            CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180) NOT VALID;
    END IF;
END $$;
