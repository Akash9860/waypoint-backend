const express = require('express');
const pool = require('../db/pool');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth, requireAdmin);

// GET /api/admin/applications
// Full applicant list with job info and current location (only present while sharing is on)
router.get('/applications', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.id, a.status, a.location_sharing_enabled, a.last_lat, a.last_lng,
              a.last_location_at, a.picked_up_at, a.created_at,
              u.id AS user_id, u.full_name, u.email,
              j.id AS job_id, j.title, j.company
       FROM applications a
       JOIN users u ON u.id = a.user_id
       JOIN jobs j ON j.id = a.job_id
       ORDER BY a.created_at DESC`
    );
    res.json({ applications: result.rows });
  } catch (err) {
    console.error('Admin list error:', err);
    res.status(500).json({ error: 'Something went wrong loading applicants' });
  }
});

// POST /api/admin/applications/:id/picked-up
// Ends location tracking for this applicant from the admin side. This is the
// admin's stop control; the candidate can also stop sharing themselves at any time
// via POST /api/applications/:id/location-sharing.
router.post('/applications/:id/picked-up', async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE applications
       SET status = 'picked_up',
           picked_up_at = now(),
           location_sharing_enabled = false
       WHERE id = $1
       RETURNING *`,
      [req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Application not found' });

    const io = req.app.get('io');
    io.to('admin-room').emit('picked-up', { applicationId: result.rows[0].id });

    res.json({ application: result.rows[0] });
  } catch (err) {
    console.error('Mark picked up error:', err);
    res.status(500).json({ error: 'Something went wrong marking this applicant picked up' });
  }
});

module.exports = router;
