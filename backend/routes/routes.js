const express = require('express');
const pool = require('../db');
const authenticateToken = require('../middleware/auth');
const requireRole = require('../middleware/role');

const router = express.Router();
router.use(authenticateToken, requireRole('Manager', 'Admin'));

function positiveNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Shared logistics resources: customers do not own drivers or routes.
router.get('/available-resources', async (req, res) => {
  try {
    const [drivers, depots] = await Promise.all([
      pool.query(`SELECT d.driver_id, d.first_name, d.last_name, d.phone,
                         v.vehicle_id, v.plate_number, v.vehicle_type, v.capacity_kg
                  FROM drivers d
                  JOIN vehicles v ON v.driver_id = d.driver_id
                  WHERE d.status = 'Available'
                    AND NOT EXISTS (
                      SELECT 1 FROM routes r
                      WHERE r.driver_id = d.driver_id
                        AND r.status IN ('Planned', 'Assigned')
                        AND r.departure_time >= CURRENT_TIMESTAMP
                    )
                  ORDER BY d.first_name, d.last_name`),
      pool.query(`SELECT depot_id, name, city, address, capacity
                  FROM depots ORDER BY city, name`)
    ]);
    return res.json({ drivers: drivers.rows, depots: depots.rows });
  } catch (error) {
    console.error('Available route resources failed:', error.message);
    return res.status(500).json({ message: 'Could not load route resources' });
  }
});

router.get('/', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT r.route_id, r.driver_id, r.vehicle_id, r.departure_time,
             r.arrival_time, r.distance_km, r.status,
             d.first_name, d.last_name, d.status AS driver_status,
             v.plate_number, v.vehicle_type, v.capacity_kg,
             start_depot.city AS from_city, start_depot.name AS from_depot,
             end_depot.city AS to_city, end_depot.name AS to_depot
      FROM routes r
      JOIN drivers d ON d.driver_id = r.driver_id
      JOIN vehicles v ON v.vehicle_id = r.vehicle_id
      LEFT JOIN LATERAL (
        SELECT dep.city, dep.name FROM route_stops rs
        JOIN depots dep ON dep.depot_id = rs.depot_id
        WHERE rs.route_id = r.route_id ORDER BY rs.stop_order ASC LIMIT 1
      ) start_depot ON TRUE
      LEFT JOIN LATERAL (
        SELECT dep.city, dep.name FROM route_stops rs
        JOIN depots dep ON dep.depot_id = rs.depot_id
        WHERE rs.route_id = r.route_id ORDER BY rs.stop_order DESC LIMIT 1
      ) end_depot ON TRUE
      ORDER BY r.departure_time DESC, r.route_id DESC
      LIMIT 200`);
    return res.json({ routes: result.rows });
  } catch (error) {
    console.error('Routes list failed:', error.message);
    return res.status(500).json({ message: 'Could not load routes' });
  }
});

router.post('/', async (req, res) => {
  const driverId = Number(req.body.driver_id);
  const vehicleId = Number(req.body.vehicle_id);
  const fromDepotId = Number(req.body.from_depot_id);
  const toDepotId = Number(req.body.to_depot_id);
  const distanceKm = positiveNumber(req.body.distance_km);
  const departureTime = req.body.departure_time;
  const arrivalTime = req.body.arrival_time || null;

  if (![driverId, vehicleId, fromDepotId, toDepotId].every(Number.isInteger) ||
      [driverId, vehicleId, fromDepotId, toDepotId].some(n => n <= 0) ||
      !distanceKm || !departureTime) {
    return res.status(400).json({ message: 'Driver, vehicle, depots, future departure time and positive distance are required' });
  }
  if (fromDepotId === toDepotId) {
    return res.status(400).json({ message: 'Pickup and delivery depots must be different' });
  }

  const departure = new Date(departureTime);
  const arrival = arrivalTime ? new Date(arrivalTime) : null;
  if (Number.isNaN(departure.getTime()) || departure <= new Date()) {
    return res.status(400).json({ message: 'Departure time must be a valid future date and time' });
  }
  if (arrival && (Number.isNaN(arrival.getTime()) || arrival <= departure)) {
    return res.status(400).json({ message: 'Arrival time must be later than departure time' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const resource = await client.query(`
      SELECT d.driver_id, d.status AS driver_status,
             v.vehicle_id, v.driver_id AS vehicle_driver_id
      FROM drivers d
      JOIN vehicles v ON v.vehicle_id = $2
      WHERE d.driver_id = $1
      FOR UPDATE OF d, v`, [driverId, vehicleId]);

    if (!resource.rowCount || Number(resource.rows[0].vehicle_driver_id) !== driverId) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Selected vehicle does not belong to this driver' });
    }
    if (resource.rows[0].driver_status !== 'Available') {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'Selected driver is not available' });
    }

    const existing = await client.query(`
      SELECT route_id FROM routes
      WHERE driver_id = $1
        AND status IN ('Planned', 'Assigned')
        AND departure_time >= CURRENT_TIMESTAMP
      LIMIT 1 FOR UPDATE`, [driverId]);
    if (existing.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'This driver already has an upcoming planned or assigned route' });
    }

    const depots = await client.query(
      'SELECT depot_id FROM depots WHERE depot_id = ANY($1::int[])',
      [[fromDepotId, toDepotId]]
    );
    if (depots.rowCount !== 2) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'One or both selected depots do not exist' });
    }

    const routeResult = await client.query(`
      INSERT INTO routes (driver_id, vehicle_id, departure_time, arrival_time, distance_km, status)
      VALUES ($1, $2, $3, $4, $5, 'Planned')
      RETURNING route_id, driver_id, vehicle_id, departure_time, arrival_time, distance_km, status`,
    [driverId, vehicleId, departure, arrival, distanceKm]);
    const route = routeResult.rows[0];

    await client.query(`
      INSERT INTO route_stops (route_id, depot_id, stop_order)
      VALUES ($1, $2, 1), ($1, $3, 2)`,
    [route.route_id, fromDepotId, toDepotId]);

    await client.query('COMMIT');
    return res.status(201).json({
      message: 'Route created successfully',
      route: { ...route, from_depot_id: fromDepotId, to_depot_id: toDepotId }
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Route creation failed:', error.message);
    return res.status(500).json({ message: 'Could not create route' });
  } finally {
    client.release();
  }
});

router.patch('/:id/cancel', async (req, res) => {
  const routeId = Number(req.params.id);
  if (!Number.isInteger(routeId) || routeId <= 0) return res.status(400).json({ message: 'Invalid route ID' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query('SELECT route_id, status FROM routes WHERE route_id = $1 FOR UPDATE', [routeId]);
    if (!result.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Route not found' });
    }
    if (result.rows[0].status !== 'Planned') {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'Only Planned routes can be cancelled' });
    }
    await client.query("UPDATE routes SET status = 'Cancelled' WHERE route_id = $1", [routeId]);
    await client.query('COMMIT');
    return res.json({ message: 'Route cancelled', route_id: routeId, status: 'Cancelled' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Route cancellation failed:', error.message);
    return res.status(500).json({ message: 'Could not cancel route' });
  } finally {
    client.release();
  }
});

module.exports = router;
