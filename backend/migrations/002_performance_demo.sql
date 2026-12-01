-- Run on a TEST copy before/after 001_week8_10.sql to capture comparable plans.
-- Baseline (before indexes):
EXPLAIN (ANALYZE, BUFFERS)
SELECT order_id, customer_id, order_date, status
FROM orders
WHERE customer_id = 5
ORDER BY order_date DESC
LIMIT 10;

-- Parcel history lookup:
EXPLAIN (ANALYZE, BUFFERS)
SELECT status, timestamp
FROM parcel_status_history
WHERE parcel_id = 1
ORDER BY timestamp DESC, history_id DESC
LIMIT 1;

-- Apply 001_week8_10.sql, then run the exact same EXPLAIN statements again.
-- Save both outputs for the professor; do not invent benchmark numbers.
