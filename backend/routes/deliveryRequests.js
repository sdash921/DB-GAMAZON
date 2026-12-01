const express = require("express");
const pool = require("../db");
const cache = require("../cache");
const authenticateToken = require("../middleware/auth");
const crypto = require("crypto");
const { calculateDeliveryPrice } = require("../pricing");

const router = express.Router();

// Get available delivery options for a request
router.get("/:id/options", authenticateToken, async (req, res) => {
    try {
        const requestId = Number(req.params.id);

        if (!Number.isInteger(requestId) || requestId <= 0) {
            return res.status(400).json({
                message: "Invalid request ID"
            });
        }

        // Find the delivery request
        const requestResult = await pool.query(
            `SELECT dr.*, pa.city AS pickup_city, da.city AS delivery_city
             FROM delivery_requests dr
             JOIN addresses pa ON pa.address_id = dr.pickup_address_id
             JOIN addresses da ON da.address_id = dr.delivery_address_id
             WHERE dr.request_id = $1`,
            [requestId]
        );

        if (requestResult.rows.length === 0) {
            return res.status(404).json({
                message: "Delivery request not found"
            });
        }

        const request = requestResult.rows[0];

        // Customers can see only their own requests
        if (
            req.user.role === "Customer" &&
            request.customer_id !== req.user.customer_id
        ) {
            return res.status(403).json({
                message: "You cannot access this request"
            });
        }

        // Only Customer, Manager and Admin roles are allowed
        if (!["Customer", "Manager", "Admin"].includes(req.user.role)) {
            return res.status(403).json({
                message: "Access denied"
            });
        }

        // City-to-city deliveries are dispatched directly to a courier; they never use depot routes.
        if (request.delivery_mode === "City") {
            return res.status(200).json({
                request_id: requestId,
                delivery_mode: "City",
                pickup_city: request.pickup_city || null,
                delivery_city: request.delivery_city || null,
                weight_kg: request.weight_kg,
                options_count: 0,
                options: []
            });
        }

        // Find suitable intercity routes
        const optionsResult = await pool.query(
            `SELECT
                r.route_id,
                r.departure_time,
                r.arrival_time,
                r.distance_km,
                r.status AS route_status,

                d.driver_id,
                d.first_name AS driver_first_name,
                d.last_name AS driver_last_name,
                d.status AS driver_status,

                v.vehicle_id,
                v.plate_number,
                v.vehicle_type,
                v.capacity_kg,

                pickup.city AS pickup_city,
                delivery.city AS delivery_city,

                EXTRACT(
                    EPOCH FROM (r.arrival_time - r.departure_time)
                ) / 3600 AS estimated_duration_hours

             FROM routes r

             JOIN drivers d
                ON r.driver_id = d.driver_id

             JOIN vehicles v
                ON r.vehicle_id = v.vehicle_id

             JOIN delivery_requests dr
                ON dr.request_id = $1

             JOIN addresses pickup
                ON dr.pickup_address_id = pickup.address_id

             JOIN addresses delivery
                ON dr.delivery_address_id = delivery.address_id

             WHERE
                dr.delivery_mode = 'Intercity'
                AND r.status = 'Planned'
                AND d.status = 'Available'
                AND v.capacity_kg >= dr.weight_kg
                AND r.departure_time::date >= dr.requested_date

                AND (
                    SELECT dep.city
                    FROM route_stops rs
                    JOIN depots dep ON rs.depot_id = dep.depot_id
                    WHERE rs.route_id = r.route_id
                    ORDER BY rs.stop_order ASC
                    LIMIT 1
                ) = pickup.city

                AND (
                    SELECT dep.city
                    FROM route_stops rs
                    JOIN depots dep ON rs.depot_id = dep.depot_id
                    WHERE rs.route_id = r.route_id
                    ORDER BY rs.stop_order DESC
                    LIMIT 1
                ) = delivery.city

                AND (
                    SELECT COUNT(*)
                    FROM route_stops rs
                    WHERE rs.route_id = r.route_id
                ) >= 2

             ORDER BY r.departure_time ASC`,
            [requestId]
        );

        res.status(200).json({
            request_id: requestId,
            pickup_city: optionsResult.rows[0]?.pickup_city || null,
            delivery_city: optionsResult.rows[0]?.delivery_city || null,
            weight_kg: request.weight_kg,
            options_count: optionsResult.rows.length,
            options: optionsResult.rows
        });

    } catch (error) {
        console.error("Delivery options error:", error);

        res.status(500).json({
            message: "Failed to find delivery options"
        });
    }
});

router.post("/", authenticateToken, async (req, res) => {
    const customerId = req.user.customer_id;

    if (req.user.role !== "Customer" || !customerId) {
        return res.status(403).json({
            message: "Only customers can create delivery requests"
        });
    }

    const {
        pickup,
        delivery,
        weight_kg,
        length_cm,
        width_cm,
        height_cm,
        delivery_type,
        requested_date,
        route_preview
    } = req.body;

    // Address text is populated either by manual entry or reverse-geocoding a map pin.
    // Coordinates must be supplied as a valid pair when present.
    const validCoordinatePair = point => {
        const hasLat = point?.latitude !== null && point?.latitude !== undefined && point?.latitude !== "";
        const hasLon = point?.longitude !== null && point?.longitude !== undefined && point?.longitude !== "";
        if (hasLat !== hasLon) return false;
        if (!hasLat) return true;
        const lat = Number(point.latitude);
        const lon = Number(point.longitude);
        return Number.isFinite(lat) && lat >= -90 && lat <= 90 && Number.isFinite(lon) && lon >= -180 && lon <= 180;
    };

    // Basic validation
    if (
        !pickup?.city?.trim() || !pickup?.street?.trim() || !pickup?.building?.trim() ||
        !delivery?.city?.trim() || !delivery?.street?.trim() || !delivery?.building?.trim() ||
        !validCoordinatePair(pickup) || !validCoordinatePair(delivery)
    ) {
        return res.status(400).json({
            message: "Pickup and delivery addresses are required"
        });
    }

    if (!Number.isFinite(Number(weight_kg)) || Number(weight_kg) <= 0) {
        return res.status(400).json({
            message: "Weight must be greater than zero"
        });
    }

    if (!["Standard", "Express"].includes(delivery_type)) {
        return res.status(400).json({
            message: "Invalid delivery type"
        });
    }

    if (
        typeof requested_date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(requested_date) ||
        !Number.isFinite(Date.parse(requested_date + "T00:00:00Z")) ||
        new Date(requested_date + "T00:00:00Z").toISOString().slice(0, 10)
            !== requested_date
    ) {
        return res.status(400).json({
            message: "A valid requested date is required (YYYY-MM-DD)"
        });
    }

    const normalizeCity = value => {
        const key = String(value || "").trim().toLocaleLowerCase("ru").replace(/\\s+/g, " ");
        const aliases = {
            "алматы":"almaty", "алма-ата":"almaty", "almaty":"almaty",
            "астана":"astana", "нур-султан":"astana", "nur-sultan":"astana", "astana":"astana",
            "караганда":"karaganda", "karaganda":"karaganda",
            "шымкент":"shymkent", "shymkent":"shymkent"
        };
        return aliases[key] || key;
    };
    const deliveryMode = normalizeCity(pickup.city) === normalizeCity(delivery.city) ? "City" : "Intercity";

    const dimensions = [length_cm, width_cm, height_cm];

    if (dimensions.some(value =>
        value != null && (!Number.isFinite(Number(value)) || Number(value) <= 0)
    )) {
        return res.status(400).json({
            message: "Dimensions must be greater than zero"
        });
    }

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        // Save pickup address
        const pickupResult = await client.query(
            `INSERT INTO addresses (city, street, building, apartment, latitude, longitude)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING address_id`,
            [
                pickup.city.trim(),
                pickup.street.trim(),
                String(pickup.building).trim(),
                pickup.apartment || null,
                pickup.latitude != null && Number.isFinite(Number(pickup.latitude)) ? Number(pickup.latitude) : null,
                pickup.longitude != null && Number.isFinite(Number(pickup.longitude)) ? Number(pickup.longitude) : null
            ]
        );

        // Save delivery address
        const deliveryResult = await client.query(
            `INSERT INTO addresses (city, street, building, apartment, latitude, longitude)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING address_id`,
            [
                delivery.city.trim(),
                delivery.street.trim(),
                String(delivery.building).trim(),
                delivery.apartment || null,
                delivery.latitude != null && Number.isFinite(Number(delivery.latitude)) ? Number(delivery.latitude) : null,
                delivery.longitude != null && Number.isFinite(Number(delivery.longitude)) ? Number(delivery.longitude) : null
            ]
        );

        // Create delivery request
        const requestResult = await client.query(
            `INSERT INTO delivery_requests (
                customer_id,
                pickup_address_id,
                delivery_address_id,
                weight_kg,
                length_cm,
                width_cm,
                height_cm,
                delivery_type,
                requested_date,
                route_distance_km,
                route_duration_min,
                weather_factor,
                delivery_mode
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             RETURNING *`,
            [
                customerId,
                pickupResult.rows[0].address_id,
                deliveryResult.rows[0].address_id,
                weight_kg,
                length_cm ?? null,
                width_cm ?? null,
                height_cm ?? null,
                delivery_type,
                requested_date,
                route_preview?.distance_km ?? null,
                route_preview?.duration_min ?? null,
                route_preview?.weather_factor ?? null,
                deliveryMode
            ]
        );

        await client.query("COMMIT");

        res.status(201).json({
            message: "Delivery request created successfully",
            request: requestResult.rows[0],
            delivery_mode: deliveryMode
        });

    } catch (error) {
        await client.query("ROLLBACK");
        console.error(error);

        res.status(500).json({
            message: "Failed to create delivery request"
        });

    } finally {
        client.release();
    }
});


// Confirm a local delivery without a depot-to-depot route. A manager assigns a courier later.
router.post('/:id/confirm-local', authenticateToken, async (req,res) => {
  const requestId=Number(req.params.id);
  if(!Number.isInteger(requestId)||requestId<=0) return res.status(400).json({message:'Invalid request ID'});
  if(req.user.role!=='Customer'||!req.user.customer_id) return res.status(403).json({message:'Only customers can confirm deliveries'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const requestResult=await client.query(`SELECT * FROM delivery_requests WHERE request_id=$1 FOR UPDATE`,[requestId]);
    if(!requestResult.rowCount){await client.query('ROLLBACK');return res.status(404).json({message:'Delivery request not found'});}
    const request=requestResult.rows[0];
    if (request.delivery_mode !== 'City') {
      await client.query('ROLLBACK');
      return res.status(409).json({message:'Only same-city deliveries can be confirmed as City Delivery. Intercity orders require a planned route.'});
    }
    if(Number(request.customer_id)!==Number(req.user.customer_id)){await client.query('ROLLBACK');return res.status(403).json({message:'You cannot confirm this request'});}
    const existing=await client.query(`SELECT order_id FROM orders WHERE request_id=$1`,[requestId]);
    if(existing.rowCount){await client.query('ROLLBACK');return res.status(409).json({message:'This request already has an order'});}
    const distance=Number(request.route_distance_km);
    if(!Number.isFinite(distance)||distance<=0){await client.query('ROLLBACK');return res.status(400).json({message:'Build the map route before confirming a local delivery.'});}
    const pricing=calculateDeliveryPrice({distanceKm:distance,weightKg:request.weight_kg,lengthCm:request.length_cm,widthCm:request.width_cm,heightCm:request.height_cm,deliveryType:request.delivery_type});
    const orderResult=await client.query(`INSERT INTO orders(request_id,customer_id,status,total_cost) VALUES($1,$2,'Created',$3) RETURNING *`,[requestId,request.customer_id,pricing.total_cost]);
    const order=orderResult.rows[0];
    const trackingNumber='GA'+crypto.randomBytes(6).toString('hex').toUpperCase();
    const parcelResult=await client.query(`INSERT INTO parcels(order_id,tracking_number,weight_kg,parcel_type) VALUES($1,$2,$3,$4) RETURNING *`,[order.order_id,trackingNumber,request.weight_kg,request.delivery_type]);
    const parcel=parcelResult.rows[0];
    await client.query(`INSERT INTO parcel_status_history(parcel_id,status) VALUES($1,'Created')`,[parcel.parcel_id]);
    await client.query('COMMIT');
    await cache.delPattern('orders:');
    res.status(201).json({message:'Local delivery order created. A manager will assign a courier.',order,parcel,pricing,dispatch_status:'Waiting for courier assignment'});
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>{});
    console.error('Local delivery confirmation failed:',error.message);
    res.status(500).json({message:'Could not confirm local delivery'});
  } finally {client.release();}
});

// Confirm delivery and create an order
router.post("/:id/confirm", authenticateToken, async (req, res) => {
    const requestId = Number(req.params.id);
    const routeId = Number(req.body?.route_id);

    if (
        !Number.isInteger(requestId) || requestId <= 0 ||
        !Number.isInteger(routeId) || routeId <= 0
    ) {
        return res.status(400).json({
            message: "Valid request ID and route ID are required"
        });
    }

    if (req.user.role !== "Customer" || !req.user.customer_id) {
        return res.status(403).json({
            message: "Only customers can confirm deliveries"
        });
    }

    let client;

    try {
        client = await pool.connect();
        await client.query("BEGIN");

        // 1. Lock and find the delivery request
        const requestResult = await client.query(
            `SELECT *
             FROM delivery_requests
             WHERE request_id = $1
             FOR UPDATE`,
            [requestId]
        );

        if (requestResult.rows.length === 0) {
            await client.query("ROLLBACK");
            return res.status(404).json({
                message: "Delivery request not found"
            });
        }

        const request = requestResult.rows[0];

        if (request.delivery_mode === "City") {
            await client.query("ROLLBACK");
            return res.status(409).json({ message: "Same-city deliveries must be confirmed as City Delivery and assigned directly to a courier." });
        }

        if (Number(request.customer_id) !== Number(req.user.customer_id)) {
            await client.query("ROLLBACK");
            return res.status(403).json({
                message: "You cannot confirm this request"
            });
        }

        // 2. Prevent duplicate orders
        const existingOrder = await client.query(
            `SELECT order_id
             FROM orders
             WHERE request_id = $1`,
            [requestId]
        );

        if (existingOrder.rows.length > 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                message: "This request already has an order"
            });
        }

        // 3. Find and lock a suitable route
        const routeResult = await client.query(
            `SELECT
                r.route_id,
                r.departure_time,
                r.arrival_time,
                r.distance_km,
                d.driver_id,
                v.vehicle_id,
                (
                    SELECT rs.depot_id
                    FROM route_stops rs
                    WHERE rs.route_id = r.route_id
                    ORDER BY rs.stop_order ASC
                    LIMIT 1
                ) AS first_depot_id

             FROM routes r
             JOIN drivers d ON r.driver_id = d.driver_id
             JOIN vehicles v ON r.vehicle_id = v.vehicle_id

             WHERE r.route_id = $1
               AND r.status = 'Planned'
               AND d.status = 'Available'
               AND v.capacity_kg >= $2
               AND r.departure_time::date >= $3

               AND (
                    SELECT dep.city
                    FROM route_stops rs
                    JOIN depots dep ON rs.depot_id = dep.depot_id
                    WHERE rs.route_id = r.route_id
                    ORDER BY rs.stop_order ASC
                    LIMIT 1
               ) = (
                    SELECT city FROM addresses
                    WHERE address_id = $4
               )

               AND (
                    SELECT dep.city
                    FROM route_stops rs
                    JOIN depots dep ON rs.depot_id = dep.depot_id
                    WHERE rs.route_id = r.route_id
                    ORDER BY rs.stop_order DESC
                    LIMIT 1
               ) = (
                    SELECT city FROM addresses
                    WHERE address_id = $5
               )

               AND (
                    SELECT COUNT(*)
                    FROM route_stops rs
                    WHERE rs.route_id = r.route_id
               ) >= 2

             FOR UPDATE OF r, d, v`,
            [
                routeId,
                request.weight_kg,
                request.requested_date,
                request.pickup_address_id,
                request.delivery_address_id
            ]
        );

        if (routeResult.rows.length === 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                message: "Selected route is no longer available or does not match the request"
            });
        }

        const route = routeResult.rows[0];

        // 4. Calculate the authoritative delivery price on the server.
        // Dimensions are optional; when supplied, volumetric weight is considered.
        const pricing = calculateDeliveryPrice({
            distanceKm: route.distance_km,
            weightKg: request.weight_kg,
            lengthCm: request.length_cm,
            widthCm: request.width_cm,
            heightCm: request.height_cm,
            deliveryType: request.delivery_type
        });

        // 5. Create order and persist its price in the same transaction.
        const orderResult = await client.query(
            `INSERT INTO orders (request_id, customer_id, status, total_cost)
             VALUES ($1, $2, 'Created', $3)
             RETURNING *`,
            [requestId, request.customer_id, pricing.total_cost]
        );

        const order = orderResult.rows[0];

        // 5. Generate a tracking number
        const trackingNumber =
            "GA" + crypto.randomBytes(6).toString("hex").toUpperCase();

        // 6. Create parcel
        const parcelResult = await client.query(
            `INSERT INTO parcels (
                order_id,
                tracking_number,
                weight_kg,
                parcel_type
             )
             VALUES ($1, $2, $3, $4)
             RETURNING *`,
            [
                order.order_id,
                trackingNumber,
                request.weight_kg,
                request.delivery_type
            ]
        );

        const parcel = parcelResult.rows[0];

        // 7. Connect order with route
        await client.query(
            `INSERT INTO order_routes (order_id, route_id)
             VALUES ($1, $2)`,
            [order.order_id, routeId]
        );

        // 8. Add initial parcel status
        await client.query(
            `INSERT INTO parcel_status_history (
                parcel_id, status, depot_id
             )
             VALUES ($1, 'Created', $2)`,
            [parcel.parcel_id, route.first_depot_id]
        );

        // 9. Reserve route and driver
        await client.query(
            `UPDATE routes
             SET status = 'Assigned'
             WHERE route_id = $1`,
            [routeId]
        );

        await client.query(
            `UPDATE drivers
             SET status = 'Busy'
             WHERE driver_id = $1`,
            [route.driver_id]
        );

        await client.query("COMMIT");
        // A newly confirmed delivery changes the orders list; clear cached pages
        // only after the transaction commits successfully.
        await cache.delPattern("orders:");

        res.status(201).json({
            message: "Delivery confirmed successfully",
            order: order,
            parcel: parcel,
            route: {
                route_id: route.route_id,
                departure_time: route.departure_time,
                arrival_time: route.arrival_time,
                distance_km: route.distance_km
            },
            pricing
        });

    } catch (error) {
        if (client) {
            await client.query("ROLLBACK").catch(() => {});
        }

        console.error("Confirm delivery error:", error);

        res.status(500).json({
            message: "Failed to confirm delivery"
        });

    } finally {
        if (client) {
            client.release();
        }
    }
});

module.exports = router;