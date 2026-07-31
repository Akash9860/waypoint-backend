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
              a.last_accuracy_m, a.last_location_at, a.picked_up_at, a.created_at,
              a.document_filename, a.document_uploaded_at,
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

// POST /api/admin/applications/:id/approve
// Lets this candidate upload a verification document.
router.post('/applications/:id/approve', async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE applications SET status = 'approved' WHERE id = $1 RETURNING *`,
      [req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Application not found' });

    const io = req.app.get('io');
    io.to('admin-room').emit('application-updated', { applicationId: result.rows[0].id, status: 'approved' });

    res.json({ application: result.rows[0] });
  } catch (err) {
    console.error('Approve error:', err);
    res.status(500).json({ error: 'Something went wrong approving this application' });
  }
});

// GET /api/admin/applications/:id/document
// Streams the candidate's uploaded PDF back for admin review.
router.get('/applications/:id/document', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT document_filename, document_mime, document_data
       FROM applications WHERE id = $1`,
      [req.params.id]
    );
    const app = result.rows[0];
    if (!app || !app.document_data) return res.status(404).json({ error: 'No document uploaded' });

    res.setHeader('Content-Type', app.document_mime || 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${app.document_filename || 'document.pdf'}"`);
    res.send(app.document_data);
  } catch (err) {
    console.error('Document download error:', err);
    res.status(500).json({ error: 'Something went wrong fetching the document' });
  }
});

// POST /api/admin/applications/:id/verify
// Marks the uploaded document as reviewed and verified.
router.post('/applications/:id/verify', async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE applications SET status = 'verified' WHERE id = $1 RETURNING *`,
      [req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Application not found' });

    const io = req.app.get('io');
    io.to('admin-room').emit('application-updated', { applicationId: result.rows[0].id, status: 'verified' });

    res.json({ application: result.rows[0] });
  } catch (err) {
    console.error('Verify error:', err);
    res.status(500).json({ error: 'Something went wrong verifying this application' });
  }
});

// GET /api/admin/applications/:id/messages
router.get('/applications/:id/messages', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM application_messages WHERE application_id = $1 ORDER BY created_at ASC`,
      [req.params.id]
    );
    res.json({ messages: result.rows });
  } catch (err) {
    console.error('Load thread error:', err);
    res.status(500).json({ error: 'Something went wrong loading messages' });
  }
});

// POST /api/admin/applications/:id/messages  { body }
// Sends a message to the candidate, visible in their "My applications" list.
router.post('/applications/:id/messages', async (req, res) => {
  const { body } = req.body || {};
  if (!body || !body.trim()) return res.status(400).json({ error: 'body is required' });

  try {
    const appCheck = await pool.query('SELECT id FROM applications WHERE id = $1', [req.params.id]);
    if (!appCheck.rows[0]) return res.status(404).json({ error: 'Application not found' });

    const senderName = req.user.email || 'Employer';
    const result = await pool.query(
      `INSERT INTO application_messages (application_id, sender_role, sender_name, body)
       VALUES ($1, 'admin', $2, $3) RETURNING *`,
      [req.params.id, senderName, body.trim()]
    );

    res.status(201).json({ message: result.rows[0] });
  } catch (err) {
    console.error('Send message error:', err);
    res.status(500).json({ error: 'Something went wrong sending the message' });
  }
});

// GET /api/admin/notifications
router.get('/notifications', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM notifications ORDER BY created_at DESC LIMIT 50`
    );
    res.json({ notifications: result.rows });
  } catch (err) {
    console.error('List notifications error:', err);
    res.status(500).json({ error: 'Something went wrong loading notifications' });
  }
});

// POST /api/admin/notifications/:id/read
router.post('/notifications/:id/read', async (req, res) => {
  try {
    await pool.query('UPDATE notifications SET is_read = true WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// POST /api/admin/notifications/read-all
router.post('/notifications/read-all', async (req, res) => {
  try {
    await pool.query('UPDATE notifications SET is_read = true WHERE is_read = false');
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong' });
  }
});

module.exports = router;