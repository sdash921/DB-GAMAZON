const express = require('express');
const bcrypt = require('bcrypt');
const pool = require('../db');
const authenticateToken = require('../middleware/auth');
const requireRole = require('../middleware/role');
const { logActivity } = require('../middleware/activity');
const cache = require('../cache');

const router = express.Router();
router.use(authenticateToken, requireRole('Manager', 'Admin'));

const clean = value => String(value ?? '').trim();
const validEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const positiveInt = value => Number.isInteger(Number(value)) && Number(value) > 0;

router.get('/', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT d.driver_id, d.first_name, d.last_name, d.phone, d.license_number, d.status,
             u.user_id, u.email,
             v.vehicle_id, v.plate_number, v.vehicle_type, v.capacity_kg
      FROM drivers d
      LEFT JOIN users u ON u.driver_id = d.driver_id
      LEFT JOIN LATERAL (
        SELECT vehicle_id, plate_number, vehicle_type, capacity_kg
        FROM vehicles WHERE driver_id = d.driver_id
        ORDER BY vehicle_id DESC LIMIT 1
      ) v ON TRUE
      ORDER BY d.driver_id DESC`);
    res.json({ couriers: result.rows });
  } catch (error) {
    console.error('Courier list failed:', error.message);
    res.status(500).json({ message: 'Could not load couriers' });
  }
});

router.post('/', async (req, res) => {
  const firstName = clean(req.body?.first_name);
  const lastName = clean(req.body?.last_name);
  const phone = clean(req.body?.phone);
  const license = clean(req.body?.license_number);
  const email = clean(req.body?.email).toLowerCase();
  const password = String(req.body?.password ?? '');
  const plate = clean(req.body?.plate_number).toUpperCase();
  const vehicleType = clean(req.body?.vehicle_type);
  const capacity = Number(req.body?.capacity_kg);

  if (!firstName || !lastName || !phone || !license || !validEmail(email) ||
      password.length < 8 || password.length > 72 || !plate || !vehicleType ||
      !Number.isFinite(capacity) || capacity <= 0) {
    return res.status(400).json({ message: 'Fill all courier, account and vehicle fields. Password must be 8–72 characters and capacity must be positive.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const duplicate = await client.query(
      `SELECT 1 FROM users WHERE email=$1
       UNION ALL SELECT 1 FROM drivers WHERE phone=$2 OR license_number=$3
       UNION ALL SELECT 1 FROM vehicles WHERE UPPER(plate_number)=UPPER($4)
       LIMIT 1`,
      [email, phone, license, plate]);
    if (duplicate.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'Email, phone, license number or vehicle plate is already registered.' });
    }

    const driver = await client.query(
      `INSERT INTO drivers(first_name,last_name,phone,license_number,status)
       VALUES($1,$2,$3,$4,'Available')
       RETURNING driver_id,first_name,last_name,phone,license_number,status`,
      [firstName,lastName,phone,license]);
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await client.query(
      `INSERT INTO users(customer_id,driver_id,email,password_hash,role)
       VALUES(NULL,$1,$2,$3,'Courier')
       RETURNING user_id,driver_id,email,role,created_at`,
      [driver.rows[0].driver_id,email,passwordHash]);
    const vehicle = await client.query(
      `INSERT INTO vehicles(driver_id,plate_number,vehicle_type,capacity_kg)
       VALUES($1,$2,$3,$4)
       RETURNING vehicle_id,driver_id,plate_number,vehicle_type,capacity_kg`,
      [driver.rows[0].driver_id,plate,vehicleType,capacity]);
    await client.query('COMMIT');

    await logActivity({ userId: user.rows[0].user_id, action: 'COURIER_CREATED', entityType: 'driver', entityId: driver.rows[0].driver_id,
      details: { email, vehicle_id: vehicle.rows[0].vehicle_id } });
    res.status(201).json({ message: 'Courier created successfully', courier: driver.rows[0], account: user.rows[0], vehicle: vehicle.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Courier creation failed:', error.message);
    res.status(500).json({ message: 'Could not create courier. Check database migration and required columns.' });
  } finally {
    client.release();
  }
});

router.get('/unassigned-orders', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT o.order_id,o.order_date,o.status,o.total_cost,o.request_id,
             p.tracking_number,dr.weight_kg,dr.delivery_type,dr.route_distance_km,dr.route_duration_min,dr.requested_date,
             pa.city AS pickup_city,pa.street AS pickup_street,pa.building AS pickup_building,pa.latitude AS pickup_latitude,pa.longitude AS pickup_longitude,
             da.city AS delivery_city,da.street AS delivery_street,da.building AS delivery_building,da.latitude AS delivery_latitude,da.longitude AS delivery_longitude
      FROM orders o
      JOIN delivery_requests dr ON dr.request_id=o.request_id
      LEFT JOIN addresses pa ON pa.address_id=dr.pickup_address_id
      LEFT JOIN addresses da ON da.address_id=dr.delivery_address_id
      LEFT JOIN LATERAL (SELECT tracking_number FROM parcels WHERE order_id=o.order_id ORDER BY parcel_id DESC LIMIT 1) p ON TRUE
      WHERE dr.delivery_mode = 'City'
        AND NOT EXISTS (SELECT 1 FROM courier_assignments ca WHERE ca.order_id=o.order_id AND ca.status <> 'Cancelled')
        AND NOT EXISTS (SELECT 1 FROM order_routes ort WHERE ort.order_id=o.order_id)
        AND o.status NOT IN ('Delivered','Cancelled')
      ORDER BY o.order_date ASC`);
    res.json({ orders: result.rows });
  } catch (error) {
    console.error('Unassigned orders failed:', error.message);
    res.status(500).json({ message: 'Could not load unassigned orders. Apply migration 005 first.' });
  }
});

router.post('/assignments', async (req, res) => {
  const orderId = Number(req.body?.order_id);
  const driverId = Number(req.body?.driver_id);
  const vehicleId = Number(req.body?.vehicle_id);
  if (![orderId,driverId,vehicleId].every(positiveInt)) return res.status(400).json({ message: 'Valid order, courier and vehicle are required.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = await client.query(`
      SELECT o.order_id,o.status,dr.weight_kg,dr.delivery_mode
      FROM orders o JOIN delivery_requests dr ON dr.request_id=o.request_id
      WHERE o.order_id=$1 FOR UPDATE OF o`, [orderId]);
    if (!order.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Order not found.' }); }
    if (['Delivered','Cancelled'].includes(order.rows[0].status)) { await client.query('ROLLBACK'); return res.status(409).json({ message: 'This order is closed.' }); }
    if (order.rows[0].delivery_mode !== 'City') { await client.query('ROLLBACK'); return res.status(409).json({ message: 'Direct courier assignment is only for same-city deliveries. Intercity orders must use a planned route.' }); }

    const driver = await client.query(`
      SELECT d.driver_id,d.status,v.vehicle_id,v.capacity_kg,v.driver_id AS vehicle_driver_id
      FROM drivers d JOIN vehicles v ON v.vehicle_id=$2
      WHERE d.driver_id=$1 FOR UPDATE OF d,v`, [driverId,vehicleId]);
    if (!driver.rowCount || Number(driver.rows[0].vehicle_driver_id)!==driverId) {
      await client.query('ROLLBACK'); return res.status(400).json({ message: 'Selected vehicle does not belong to this courier.' });
    }
    if (driver.rows[0].status !== 'Available' || Number(driver.rows[0].capacity_kg) < Number(order.rows[0].weight_kg)) {
      await client.query('ROLLBACK'); return res.status(409).json({ message: 'Courier is busy or vehicle capacity is insufficient.' });
    }
    const current = await client.query(
      `SELECT 1 FROM courier_assignments WHERE driver_id=$1 AND status IN ('Assigned','Picked Up','In Transit')`,
      [driverId]);
    if (current.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ message: 'Courier already has an active delivery.' }); }
    const previous = await client.query(
      `SELECT assignment_id FROM courier_assignments WHERE order_id=$1 AND status <> 'Cancelled'`,
      [orderId]);
    if (previous.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ message: 'Order already has an active courier assignment.' }); }

    const assignment = await client.query(`
      INSERT INTO courier_assignments(order_id,driver_id,vehicle_id,assigned_by,status)
      VALUES($1,$2,$3,$4,'Assigned')
      RETURNING *`, [orderId,driverId,vehicleId,req.user.user_id]);
    await client.query(`UPDATE drivers SET status='Busy' WHERE driver_id=$1`, [driverId]);
    // Keep the parcel/order in Created until the courier physically picks it up.
    await client.query('COMMIT');
    await cache.delPattern('orders:');
    await logActivity({ userId:req.user.user_id, action:'COURIER_ASSIGNED', entityType:'order', entityId:orderId,
      details:{ driver_id:driverId, vehicle_id:vehicleId } });
    res.status(201).json({ message:'Courier assigned successfully', assignment:assignment.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') return res.status(409).json({ message:'Order or courier already has an active assignment.' });
    console.error('Courier assignment failed:', error.message);
    res.status(500).json({ message:'Could not assign courier.' });
  } finally { client.release(); }
});

router.patch('/assignments/:id/status', async (req,res) => {
  const id=Number(req.params.id);
  const status=clean(req.body?.status);
  const allowed=['Assigned','Picked Up','In Transit','Delivered','Cancelled'];
  if (!positiveInt(id) || !allowed.includes(status)) return res.status(400).json({ message:'Invalid assignment or status.' });
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const found=await client.query(`SELECT assignment_id,order_id,driver_id,status FROM courier_assignments WHERE assignment_id=$1 FOR UPDATE`,[id]);
    if (!found.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({message:'Assignment not found.'}); }
    const old=found.rows[0];
    if (['Delivered','Cancelled'].includes(old.status)) { await client.query('ROLLBACK'); return res.status(409).json({message:'Closed assignment cannot be changed.'}); }
    const nextAllowed = { Assigned:['Picked Up','Cancelled'], 'Picked Up':['In Transit','Cancelled'], 'In Transit':['Delivered','Cancelled'] };
    if (!(nextAllowed[old.status] || []).includes(status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({message:`Invalid assignment transition: ${old.status} → ${status}`});
    }
    const updated=await client.query(`UPDATE courier_assignments SET status=$2,updated_at=NOW() WHERE assignment_id=$1 RETURNING *`,[id,status]);
    const trackingStatus = { 'Picked Up':'In Transit', 'In Transit':'Out for delivery', 'Delivered':'Delivered', 'Cancelled':'Cancelled' }[status];
    const parcel = await client.query(`SELECT parcel_id FROM parcels WHERE order_id=$1 ORDER BY parcel_id DESC LIMIT 1`,[old.order_id]);
    if (parcel.rowCount && trackingStatus) {
      await client.query(`INSERT INTO parcel_status_history(parcel_id,status) VALUES($1,$2)`,[parcel.rows[0].parcel_id,trackingStatus]);
    }
    if (status==='Delivered' || status==='Cancelled') {
      await client.query(`UPDATE drivers SET status='Available' WHERE driver_id=$1`,[old.driver_id]);
    }
    if (trackingStatus) await client.query(`UPDATE orders SET status=$2 WHERE order_id=$1`,[old.order_id,trackingStatus]);
    await client.query('COMMIT');
    await cache.delPattern('orders:');
    await logActivity({ userId:req.user.user_id, action:'COURIER_ASSIGNMENT_STATUS', entityType:'order', entityId:old.order_id, details:{status} });
    res.json({message:'Assignment status updated',assignment:updated.rows[0]});
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>{});
    console.error('Assignment status update failed:',error.message);
    res.status(500).json({message:'Could not update assignment status'});
  } finally { client.release(); }
});

module.exports=router;
