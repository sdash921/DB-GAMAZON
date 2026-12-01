-- GAmazon delivery pricing: one-time backfill for existing orders without a price.
-- Run once in pgAdmin / Query Tool after taking a database backup.
-- New orders are priced automatically by deliveryRequests.js.

UPDATE orders AS o
SET total_cost = ROUND(
    (
        500
        + (r.distance_km * 25)
        + GREATEST(
            dr.weight_kg,
            COALESCE(
                (dr.length_cm * dr.width_cm * dr.height_cm) / 5000.0,
                0
            )
        ) * 100
    )
    * CASE WHEN dr.delivery_type = 'Express' THEN 1.3 ELSE 1.0 END
, 2)
FROM delivery_requests AS dr,
     order_routes AS ort,
     routes AS r
WHERE dr.request_id = o.request_id
  AND ort.order_id = o.order_id
  AND r.route_id = ort.route_id
  AND o.total_cost IS NULL;
