const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const pool = require('../db');
const authenticateToken = require('../middleware/auth');
const { logActivity } = require('../middleware/activity');
const router = express.Router();
const uploadDir = path.join(__dirname, '..', 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const allowed = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const storage = multer.diskStorage({ destination: uploadDir, filename: (req, file, cb) => cb(null, `${Date.now()}-${require('crypto').randomBytes(12).toString('hex')}${path.extname(file.originalname).toLowerCase()}`) });
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024, files: 1 }, fileFilter: (req, file, cb) => cb(null, allowed.has(file.mimetype)) });
router.post('/parcel/:trackingNumber', authenticateToken, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'Attach a PDF, JPG, PNG or WEBP file (max 5 MB)' });
  try {
    const found = await pool.query(`SELECT p.parcel_id, o.customer_id FROM parcels p JOIN orders o ON o.order_id=p.order_id WHERE p.tracking_number=$1`, [req.params.trackingNumber]);
    if (!found.rowCount) { fs.unlinkSync(req.file.path); return res.status(404).json({ message: 'Parcel not found' }); }
    const parcel = found.rows[0];
    if (req.user.role === 'Customer' && Number(req.user.customer_id) !== Number(parcel.customer_id)) { fs.unlinkSync(req.file.path); return res.status(403).json({ message: 'Access denied' }); }
    if (!['Customer','Manager','Admin'].includes(req.user.role)) { fs.unlinkSync(req.file.path); return res.status(403).json({ message: 'Access denied' }); }
    const saved = await pool.query(`INSERT INTO parcel_files (parcel_id, uploaded_by, original_name, stored_name, mime_type, size_bytes)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING file_id, original_name, mime_type, size_bytes, created_at`, [parcel.parcel_id, req.user.user_id, path.basename(req.file.originalname), req.file.filename, req.file.mimetype, req.file.size]);
    await logActivity({ userId: req.user.user_id, action: 'PARCEL_FILE_UPLOADED', entityType: 'parcel', entityId: parcel.parcel_id, details: { file_id: saved.rows[0].file_id } });
    res.status(201).json({ message: 'File uploaded', file: saved.rows[0] });
  } catch (err) { if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); console.error('Upload error:', err.message); res.status(500).json({ message: 'File upload failed' }); }
});
router.get('/parcel/:trackingNumber', authenticateToken, async (req, res) => {
  if (!['Customer', 'Manager', 'Admin'].includes(req.user.role)) return res.status(403).json({ message: 'Access denied' });
  try {
    const result = await pool.query(`SELECT f.file_id, f.original_name, f.mime_type, f.size_bytes, f.created_at, u.email AS uploaded_by
      FROM parcel_files f
      JOIN parcels p ON p.parcel_id=f.parcel_id
      LEFT JOIN users u ON u.user_id=f.uploaded_by
      JOIN orders o ON o.order_id=p.order_id
      WHERE p.tracking_number=$1 AND ($2 <> 'Customer' OR o.customer_id=$3)
      ORDER BY f.created_at DESC, f.file_id DESC`, [req.params.trackingNumber, req.user.role, req.user.customer_id || null]);
    res.json({ files: result.rows });
  } catch (err) { console.error('File list error:', err.message); res.status(500).json({ message: 'Could not load files' }); }
});

router.get('/:fileId/download', authenticateToken, async (req, res) => {
  const fileId = Number(req.params.fileId);
  if (!Number.isInteger(fileId) || fileId <= 0) return res.status(400).json({ message: 'Invalid file ID' });
  try {
    const result = await pool.query(`SELECT f.*, o.customer_id FROM parcel_files f JOIN parcels p ON p.parcel_id=f.parcel_id JOIN orders o ON o.order_id=p.order_id WHERE f.file_id=$1`, [fileId]);
    if (!result.rowCount) return res.status(404).json({ message: 'File not found' });
    const file = result.rows[0];
    if (req.user.role === 'Customer' && Number(req.user.customer_id) !== Number(file.customer_id)) return res.status(403).json({ message: 'Access denied' });
    if (!['Customer','Manager','Admin'].includes(req.user.role)) return res.status(403).json({ message: 'Access denied' });
    const fullPath = path.join(uploadDir, path.basename(file.stored_name));
    if (!fs.existsSync(fullPath)) return res.status(404).json({ message: 'Stored file is missing' });
    res.download(fullPath, file.original_name);
  } catch (err) { console.error('File download error:', err.message); res.status(500).json({ message: 'File download failed' }); }
});
module.exports = router;
