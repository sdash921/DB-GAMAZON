const express = require('express');
const pool = require('../db');
const authenticateToken = require('../middleware/auth');
const requireRole = require('../middleware/role');

const router = express.Router();
router.use(authenticateToken, requireRole('Admin'));

// Aggregated operational metrics for the administrator dashboard.
router.get('/dashboard', async (req, res) => {
  try {
    const [totals, statuses, daily, topCustomers] = await Promise.all([
      pool.query(`SELECT
        (SELECT COUNT(*)::int FROM orders) AS total_orders,
        (SELECT COUNT(*)::int FROM customers) AS total_customers,
        (SELECT COUNT(*)::int FROM parcels) AS total_parcels,
        COALESCE((SELECT SUM(total_cost) FROM orders), 0)::numeric(14,2) AS total_revenue,
        (SELECT COUNT(*)::int FROM parcels p JOIN orders o ON o.order_id=p.order_id WHERE o.status='Delivered') AS delivered_parcels`),
      pool.query(`SELECT status, COUNT(*)::int AS count
        FROM orders GROUP BY status ORDER BY count DESC, status`),
      pool.query(`SELECT days.day::date AS date, COUNT(o.order_id)::int AS count
        FROM generate_series(CURRENT_DATE - INTERVAL '6 days', CURRENT_DATE, INTERVAL '1 day') AS days(day)
        LEFT JOIN orders o ON o.order_date::date = days.day::date
        GROUP BY days.day ORDER BY days.day`),
      pool.query(`SELECT c.customer_id, c.first_name, c.last_name, c.email,
          COUNT(o.order_id)::int AS orders_count,
          COALESCE(SUM(o.total_cost),0)::numeric(14,2) AS total_spent
        FROM customers c LEFT JOIN orders o ON o.customer_id=c.customer_id
        GROUP BY c.customer_id, c.first_name, c.last_name, c.email
        ORDER BY orders_count DESC, total_spent DESC, c.customer_id
        LIMIT 5`)
    ]);
    res.json({
      generated_at: new Date().toISOString(),
      totals: totals.rows[0],
      orders_by_status: statuses.rows,
      orders_last_7_days: daily.rows,
      top_customers: topCustomers.rows
    });
  } catch (error) {
    console.error('Admin dashboard query failed:', error.message);
    res.status(500).json({ message: 'Could not load analytics dashboard' });
  }
});

function csvCell(value) {
  let text = value == null ? '' : String(value);
  // Prevent spreadsheet formula injection in exported text fields.
  if (/^[=+@\-]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

router.get('/reports/orders.csv', async (req, res) => {
  try {
    const result = await pool.query(`SELECT o.order_id, o.request_id, o.customer_id,
        c.first_name, c.last_name, c.email, o.order_date, o.status, o.total_cost,
        p.tracking_number
      FROM orders o
      LEFT JOIN customers c ON c.customer_id=o.customer_id
      LEFT JOIN LATERAL (SELECT tracking_number FROM parcels WHERE order_id=o.order_id ORDER BY parcel_id DESC LIMIT 1) p ON true
      ORDER BY o.order_date DESC, o.order_id DESC`);
    const headers = ['order_id','request_id','customer_id','first_name','last_name','email','order_date','status','total_cost','tracking_number'];
    const lines = [headers.join(','), ...result.rows.map(row => headers.map(key => csvCell(row[key])).join(','))];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="gamazon-orders-report.csv"');
    res.send('\uFEFF' + lines.join('\r\n'));
  } catch (error) {
    console.error('Orders CSV export failed:', error.message);
    res.status(500).json({ message: 'Could not export orders report' });
  }
});

module.exports = router;
