const express = require('express');
const pool = require('../db');
const authenticateToken = require('../middleware/auth');
const router = express.Router();

router.get('/me/assignments', authenticateToken, async (req,res) => {
  if (req.user.role !== 'Courier' || !req.user.driver_id) return res.status(403).json({message:'Courier account required'});
  try {
    const result=await pool.query(`
      SELECT ca.assignment_id,ca.order_id,ca.status,ca.assigned_at,
             p.tracking_number,dr.weight_kg,
             pa.city AS pickup_city,pa.street AS pickup_street,pa.building AS pickup_building,
             da.city AS delivery_city,da.street AS delivery_street,da.building AS delivery_building
      FROM courier_assignments ca
      JOIN orders o ON o.order_id=ca.order_id
      JOIN delivery_requests dr ON dr.request_id=o.request_id
      LEFT JOIN parcels p ON p.order_id=o.order_id
      LEFT JOIN addresses pa ON pa.address_id=dr.pickup_address_id
      LEFT JOIN addresses da ON da.address_id=dr.delivery_address_id
      WHERE ca.driver_id=$1
      ORDER BY ca.assigned_at DESC`,[req.user.driver_id]);
    res.json({assignments:result.rows});
  } catch(error) { console.error('Courier self assignments failed:',error.message); res.status(500).json({message:'Could not load your deliveries'}); }
});

router.patch('/me/assignments/:id/status', authenticateToken, async (req,res) => {
  if (req.user.role !== 'Courier' || !req.user.driver_id) return res.status(403).json({message:'Courier account required'});
  const id=Number(req.params.id), status=String(req.body?.status||'');
  if (!Number.isInteger(id) || !['Picked Up','In Transit','Delivered'].includes(status)) return res.status(400).json({message:'Invalid status'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const found=await client.query(`SELECT assignment_id,order_id,driver_id,status FROM courier_assignments WHERE assignment_id=$1 AND driver_id=$2 FOR UPDATE`,[id,req.user.driver_id]);
    if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({message:'Assignment not found'});}
    const current=found.rows[0];
    const allowedNext={Assigned:['Picked Up'], 'Picked Up':['In Transit'], 'In Transit':['Delivered']};
    if(!(allowedNext[current.status]||[]).includes(status)){await client.query('ROLLBACK');return res.status(409).json({message:'Invalid status transition'});}
    await client.query(`UPDATE courier_assignments SET status=$2,updated_at=NOW() WHERE assignment_id=$1`,[id,status]);
    const trackingStatus = { 'Picked Up':'In Transit', 'In Transit':'Out for delivery', 'Delivered':'Delivered' }[status];
    const parcel=await client.query(`SELECT parcel_id FROM parcels WHERE order_id=$1 ORDER BY parcel_id DESC LIMIT 1`,[current.order_id]);
    if(parcel.rowCount) await client.query(`INSERT INTO parcel_status_history(parcel_id,status) VALUES($1,$2)`,[parcel.rows[0].parcel_id,trackingStatus]);
    await client.query(`UPDATE orders SET status=$2 WHERE order_id=$1`,[current.order_id,trackingStatus]);
    if(status==='Delivered') await client.query(`UPDATE drivers SET status='Available' WHERE driver_id=$1`,[req.user.driver_id]);
    await client.query('COMMIT');
    res.json({message:'Delivery status updated'});
  } catch(error){await client.query('ROLLBACK').catch(()=>{});console.error(error.message);res.status(500).json({message:'Could not update delivery status'});}
  finally{client.release();}
});
module.exports=router;
