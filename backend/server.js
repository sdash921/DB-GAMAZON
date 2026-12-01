require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const pool = require("./db");
const { initCache } = require("./cache");
const authRoutes = require("./routes/auth");
const orderRoutes = require("./routes/orders");
const deliveryRequestRoutes = require("./routes/deliveryRequests");
const trackingRoutes = require("./routes/tracking");
const fileRoutes = require("./routes/files");
const adminRoutes = require("./routes/admin");
const routeManagementRoutes = require("./routes/routes");
const courierRoutes = require("./routes/couriers");
const courierSelfRoutes = require("./routes/courierSelf");
const authenticateToken = require("./middleware/auth");
const requireRole = require("./middleware/role");

const app = express();
app.disable("x-powered-by");
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));

const allowedOrigins = (process.env.CORS_ORIGINS || "http://localhost:3000,http://127.0.0.1:5500,https://sdash921.github.io")
  .split(",").map(value => value.trim()).filter(Boolean);
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin not allowed by CORS"));
  },
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"]
}));
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: false, limit: "20kb" }));

app.use("/api/", rateLimit({
  windowMs: 15 * 60 * 1000, limit: 300,
  standardHeaders: "draft-7", legacyHeaders: false,
  message: { message: "Too many requests. Please try again later." }
}));
app.use("/api/auth/login", rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10,
  standardHeaders: "draft-7", legacyHeaders: false,
  message: { message: "Too many login attempts. Try again later." }
}));
app.use("/api/auth/register", rateLimit({
  windowMs: 60 * 60 * 1000, limit: 5,
  standardHeaders: "draft-7", legacyHeaders: false
}));

app.use("/api/auth", authRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/delivery-requests", deliveryRequestRoutes);
app.use("/api/tracking", trackingRoutes);
app.use("/api/files", fileRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/routes", routeManagementRoutes);
app.use("/api/couriers", courierSelfRoutes);
app.use("/api/couriers", courierRoutes);

app.get("/", (req, res) => res.json({ message: "GAmazon API is running" }));
app.get("/api/health", async (req, res) => {
  try { await pool.query("SELECT 1"); return res.json({ status: "ok", database: "connected" }); }
  catch (error) { console.error("Health check failed:", error.message); return res.status(503).json({ status: "error", database: "unavailable" }); }
});
app.get("/api/test-db", async (req, res) => {
  try { const result = await pool.query("SELECT NOW()"); return res.json({ message: "Database connected!", time: result.rows[0].now }); }
  catch (error) { console.error("Database test failed:", error.message); return res.status(500).json({ message: "Database connection failed" }); }
});
app.get("/api/customers", authenticateToken, requireRole("Manager", "Admin"), async (req, res) => {
  try {
    const result = await pool.query("SELECT customer_id, first_name, last_name, phone, email FROM customers ORDER BY customer_id");
    return res.json(result.rows);
  } catch (error) { console.error("Customers query failed:", error.message); return res.status(500).json({ message: "Failed to get customers" }); }
});
app.get("/api/profile", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT user_id, customer_id, email, role, created_at FROM users WHERE user_id = $1",
      [req.user.user_id]
    );
    if (!result.rowCount) return res.status(404).json({ message: "User not found" });
    return res.json({ user: result.rows[0] });
  } catch (error) { console.error("Profile query failed:", error.message); return res.status(500).json({ message: "Failed to get profile" }); }
});
app.get("/api/activity", authenticateToken, requireRole("Manager", "Admin"), async (req, res) => {
  try {
    const requested = Number(req.query.limit || 50);
    const limit = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), 200) : 50;
    const result = await pool.query(
      `SELECT activity_id, user_id, action, entity_type, entity_id, details, created_at
       FROM activity_logs ORDER BY created_at DESC LIMIT $1`, [limit]
    );
    return res.json({ events: result.rows });
  } catch (error) { console.error("Activity query failed:", error.message); return res.status(500).json({ message: "Could not load activity log" }); }
});
app.get("/api/admin", authenticateToken, requireRole("Admin"), (req, res) => res.json({ message: "Welcome to Admin area", user: req.user }));
app.get("/api/manager", authenticateToken, requireRole("Manager", "Admin"), (req, res) => res.json({ message: "Welcome to Manager area", user: req.user }));
app.get("/api/customer", authenticateToken, requireRole("Customer", "Admin"), (req, res) => res.json({ message: "Welcome to Customer area", user: req.user }));

app.use((error, req, res, next) => {
  if (error instanceof SyntaxError && "body" in error) return res.status(400).json({ message: "Invalid JSON body" });
  if (error.message === "Origin not allowed by CORS") return res.status(403).json({ message: "Origin not allowed" });
  if (error.name === "MulterError") return res.status(400).json({ message: "Invalid upload or file is too large" });
  console.error("Unhandled request error:", error.message);
  return res.status(500).json({ message: "Internal server error" });
});

const PORT = Number(process.env.PORT || 3000);
if (require.main === module) {
  initCache().finally(() => app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`)));
}
module.exports = app;
