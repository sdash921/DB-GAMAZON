-- GAmazon Weeks 8-10 migration. Safe to run more than once.
CREATE INDEX IF NOT EXISTS idx_orders_customer_date ON orders (customer_id, order_date DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status_date ON orders (status, order_date DESC);
CREATE INDEX IF NOT EXISTS idx_parcels_order_id ON parcels (order_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_parcels_tracking_number ON parcels (tracking_number);
CREATE INDEX IF NOT EXISTS idx_parcel_history_latest ON parcel_status_history (parcel_id, timestamp DESC, history_id DESC);
CREATE INDEX IF NOT EXISTS idx_routes_status_departure ON routes (status, departure_time);
CREATE INDEX IF NOT EXISTS idx_route_stops_route_order ON route_stops (route_id, stop_order);
CREATE INDEX IF NOT EXISTS idx_delivery_requests_customer_date ON delivery_requests (customer_id, requested_date DESC);

CREATE TABLE IF NOT EXISTS activity_logs (
  activity_id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NULL REFERENCES users(user_id) ON DELETE SET NULL,
  action VARCHAR(100) NOT NULL,
  entity_type VARCHAR(50),
  entity_id VARCHAR(100),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_user ON activity_logs (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS parcel_files (
  file_id BIGSERIAL PRIMARY KEY,
  parcel_id INTEGER NOT NULL REFERENCES parcels(parcel_id) ON DELETE CASCADE,
  uploaded_by INTEGER NULL REFERENCES users(user_id) ON DELETE SET NULL,
  original_name VARCHAR(255) NOT NULL,
  stored_name VARCHAR(255) NOT NULL UNIQUE,
  mime_type VARCHAR(100) NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_parcel_files_parcel ON parcel_files (parcel_id, created_at DESC);

select * from parcel_files;


select * from users;