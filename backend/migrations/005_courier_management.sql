-- GAmazon courier management. Safe/idempotent; preserves existing users, drivers and vehicles.
ALTER TABLE users ALTER COLUMN customer_id DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS driver_id INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_driver_id_fkey'
  ) THEN
    ALTER TABLE users ADD CONSTRAINT users_driver_id_fkey
      FOREIGN KEY (driver_id) REFERENCES drivers(driver_id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_driver_id
  ON users(driver_id) WHERE driver_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS courier_assignments (
  assignment_id BIGSERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
  driver_id INTEGER NOT NULL REFERENCES drivers(driver_id) ON DELETE RESTRICT,
  vehicle_id INTEGER NOT NULL REFERENCES vehicles(vehicle_id) ON DELETE RESTRICT,
  assigned_by INTEGER REFERENCES users(user_id) ON DELETE SET NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'Assigned'
    CHECK (status IN ('Assigned','Picked Up','In Transit','Delivered','Cancelled')),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- City deliveries do not belong to a depot; retain history without forcing a fake depot.
ALTER TABLE parcel_status_history ALTER COLUMN depot_id DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_order_courier_assignment
  ON courier_assignments(order_id)
  WHERE status IN ('Assigned','Picked Up','In Transit');

CREATE INDEX IF NOT EXISTS idx_courier_assignments_driver_status
  ON courier_assignments(driver_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_courier_assignment
  ON courier_assignments(driver_id)
  WHERE status IN ('Assigned','Picked Up','In Transit');

