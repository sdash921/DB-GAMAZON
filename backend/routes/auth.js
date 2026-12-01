const express = require("express");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const pool = require("../db");
const { validate, authSchemas } = require("../middleware/validate");
const { logActivity } = require("../middleware/activity");

const router = express.Router();

router.post("/register", validate(authSchemas.register), async (req, res) => {
  const { first_name, last_name, phone, email, password } = req.body;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query("SELECT user_id FROM users WHERE email = $1", [email]);
    if (existing.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "User with this email already exists" });
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const customer = await client.query(
      `INSERT INTO customers (first_name, last_name, phone, email)
       VALUES ($1, $2, $3, $4) RETURNING customer_id`,
      [first_name, last_name, phone, email]
    );
    const user = await client.query(
      `INSERT INTO users (customer_id, email, password_hash, role)
       VALUES ($1, $2, $3, 'Customer')
       RETURNING user_id, customer_id, email, role, created_at`,
      [customer.rows[0].customer_id, email, passwordHash]
    );
    await client.query("COMMIT");
    await logActivity({ userId: user.rows[0].user_id, action: "USER_REGISTERED", entityType: "user", entityId: user.rows[0].user_id });
    return res.status(201).json({ message: "User registered successfully", user: user.rows[0] });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Registration failed:", error.message);
    return res.status(500).json({ message: "Registration failed" });
  } finally {
    client.release();
  }
});

router.post("/login", validate(authSchemas.login), async (req, res) => {
  try {
    const secret = process.env.JWT_SECRET;
    if (!secret) return res.status(500).json({ message: "Authentication is not configured" });
    const { email, password } = req.body;
    const result = await pool.query(
      `SELECT user_id, customer_id, driver_id, email, password_hash, role
       FROM users WHERE email = $1`, [email]
    );
    if (!result.rowCount) return res.status(401).json({ message: "Invalid email or password" });
    const user = result.rows[0];
    const matches = await bcrypt.compare(password, user.password_hash);
    if (!matches) return res.status(401).json({ message: "Invalid email or password" });
    const token = jwt.sign(
      { user_id: user.user_id, customer_id: user.customer_id, driver_id: user.driver_id, role: user.role },
      secret, { expiresIn: "1h" }
    );
    await logActivity({ userId: user.user_id, action: "USER_LOGIN", entityType: "user", entityId: user.user_id });
    return res.json({
      message: "Login successful", token,
      user: { user_id: user.user_id, customer_id: user.customer_id, driver_id: user.driver_id, email: user.email, role: user.role }
    });
  } catch (error) {
    console.error("Login failed:", error.message);
    return res.status(500).json({ message: "Login failed" });
  }
});

module.exports = router;
