const express = require("express");
const pool = require("../db");
const authenticateToken = require("../middleware/auth");
const cache = require("../cache");

const router = express.Router();

router.get("/", authenticateToken, async (req, res) => {
  try {
    const page = Number(req.query.page || 1);
    const limit = Number(req.query.limit || 10);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      return res.status(400).json({ message: "Invalid page or limit" });
    }
    if (req.query.search && String(req.query.search).length > 100) {
      return res.status(400).json({ message: "Search query is too long" });
    }
    const allowedSort = ["order_id", "order_date", "total_cost", "status"];
    const sort = allowedSort.includes(req.query.sort) ? req.query.sort : "order_date";
    const order = req.query.order === "asc" ? "ASC" : "DESC";
    const conditions = [];
    const values = [];

    if (req.user.role === "Customer") {
      values.push(req.user.customer_id);
      conditions.push(`o.customer_id = $${values.length}`);
    } else if (!["Manager", "Admin"].includes(req.user.role)) {
      return res.status(403).json({ message: "Access denied" });
    }
    if (req.query.status) {
      values.push(String(req.query.status));
      conditions.push(`o.status = $${values.length}`);
    }
    if (req.query.search) {
      values.push(`%${String(req.query.search)}%`);
      conditions.push(`(o.order_id::text ILIKE $${values.length} OR EXISTS (
        SELECT 1 FROM parcels p WHERE p.order_id = o.order_id
        AND p.tracking_number ILIKE $${values.length}
      ))`);
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const cacheKey = `orders:${req.user.role}:${req.user.customer_id || "all"}:${JSON.stringify({ page, limit, sort, order, status: req.query.status || "", search: req.query.search || "" })}`;
    const cached = await cache.get(cacheKey);
    if (cached) return res.json({ ...cached, cached: true });

    const count = await pool.query(`SELECT COUNT(*) FROM orders o ${whereClause}`, values);
    const total = Number(count.rows[0].count);
    const dataValues = [...values, limit, (page - 1) * limit];
    const result = await pool.query(
      `SELECT o.order_id, o.customer_id, o.order_date, o.status, o.total_cost,
              p.tracking_number
       FROM orders o
       LEFT JOIN LATERAL (
         SELECT tracking_number FROM parcels
         WHERE order_id = o.order_id
         ORDER BY parcel_id DESC LIMIT 1
       ) p ON true
       ${whereClause}
       ORDER BY o.${sort} ${order}, o.order_id DESC
       LIMIT $${dataValues.length - 1} OFFSET $${dataValues.length}`,
      dataValues
    );
    const payload = { page, limit, total, totalPages: Math.ceil(total / limit), orders: result.rows, cached: false };
    await cache.set(cacheKey, payload, 15);
    return res.json(payload);
  } catch (error) {
    console.error("Orders query failed:", error.message);
    return res.status(500).json({ message: "Failed to get orders" });
  }
});

module.exports = router;
