-- Persist the dispatch model for each delivery request.
-- Existing requests remain Intercity unless both saved cities clearly match.
ALTER TABLE delivery_requests
  ADD COLUMN IF NOT EXISTS delivery_mode VARCHAR(20) NOT NULL DEFAULT 'Intercity';

UPDATE delivery_requests dr
SET delivery_mode = 'City'
FROM addresses pa, addresses da
WHERE pa.address_id = dr.pickup_address_id
  AND da.address_id = dr.delivery_address_id
  AND lower(regexp_replace(trim(pa.city), '\\s+', ' ', 'g')) =
      lower(regexp_replace(trim(da.city), '\\s+', ' ', 'g'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.delivery_requests'::regclass
      AND conname = 'delivery_requests_delivery_mode_check'
  ) THEN
    ALTER TABLE delivery_requests
      ADD CONSTRAINT delivery_requests_delivery_mode_check
      CHECK (delivery_mode IN ('City', 'Intercity'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_delivery_requests_mode_date
  ON delivery_requests(delivery_mode, requested_date);
