const pool = require('../db');
async function logActivity({ userId = null, action, entityType = null, entityId = null, details = {} }) {
  try {
    await pool.query(`INSERT INTO activity_logs (user_id, action, entity_type, entity_id, details)
      VALUES ($1, $2, $3, $4, $5::jsonb)`, [userId, action, entityType, entityId == null ? null : String(entityId), JSON.stringify(details)]);
  } catch (err) { console.error('Activity log write failed:', err.message); }
}
module.exports = { logActivity };
