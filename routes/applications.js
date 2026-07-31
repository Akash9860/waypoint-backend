const express = require('express');
const multer = require('multer');
const pool = require('../db/pool');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (req, file, cb) => {
    if (file.mimetype !== 'application/pdf') {
      return cb(new Error('Only PDF files are accepted'));
    }
    cb(null, true);
  },
});

// POST /api/applications  { jobId }
// Candidate applies to a job. Location sharing starts OFF — it's a separate opt-in step.
router.post('/', requireAuth, async (req, res) => {
  const { jobId } = req.body || {};
  if (!jobId) return res.status(400).json({ error: 'jobId is required' });

  try {
    const job = await pool.query('SELECT id FROM jobs WHERE id = $1', [jobId]);
    if (!job.rows[0]) return res.status(404).json({ error: 'Job not found' });

    const result = await pool.query(
      `INSERT INTO applications (job_id, user_id)
       VALUES ($1, $2)
       ON CONFLICT (job_id, user_id) DO NOTHING
       RETURNING *`,
      [jobId, req.user.id]
    );

    if (!result.rows[0]) {
      return res.status(409).json({ error: 'You already applied to this job' });
    }

    res.status(201).json({ application: result.rows[0] });
  } catch (err) {
    console.error('Apply error:', err);
    res.status(500).json({ error: 'Something went wrong submitting your application' });
  }
});

// GET /api/applications/mine
router.get('/mine', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.id, a.job_id, a.status, a.location_sharing_enabled,
              a.last_lat, a.last_lng, a.last_location_at, a.picked_up_at,
              a.document_filename, a.document_uploaded_at,
              a.created_at, j.title, j.company
       FROM applications a JOIN jobs j ON j.id = a.job_id
       WHERE a.user_id = $1 ORDER BY a.created_at DESC`,
      [req.user.id]
    );
    const applications = result.rows;

    if (applications.length) {
      const ids = applications.map((a) => a.id);
      const msgResult = await pool.query(
        `SELECT * FROM application_messages WHERE application_id = ANY($1::int[]) ORDER BY created_at ASC`,
        [ids]
      );
      const byApp = {};
      msgResult.rows.forEach((m) => {
        if (!byApp[m.application_id]) byApp[m.application_id] = [];
        byApp[m.application_id].push(m);
      });
      applications.forEach((a) => { a.messages = byApp[a.id] || []; });
    }

    // sort verified applications to the top, most recent first within each group
    applications.sort((a, b) => {
      if (a.status === 'verified' && b.status !== 'verified') return -1;
      if (b.status === 'verified' && a.status !== 'verified') return 1;
      return new Date(b.created_at) - new Date(a.created_at);
    });
    res.json({ applications });
  } catch (err) {
    console.error('List applications error:', err);
    res.status(500).json({ error: 'Something went wrong loading your applications' });
  }
});

// POST /api/applications/:id/location-sharing  { enabled: true|false }
// The candidate is the ONLY one who can turn this on or off. Explicit, revocable consent.
router.post('/:id/location-sharing', requireAuth, async (req, res) => {
  const { enabled } = req.body || {};
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled (boolean) is required' });

  try {
    const result = await pool.query(
      `UPDATE applications
       SET location_sharing_enabled = $1,
           last_lat = CASE WHEN $1 = false THEN NULL ELSE last_lat END,
           last_lng = CASE WHEN $1 = false THEN NULL ELSE last_lng END,
           last_accuracy_m = CASE WHEN $1 = false THEN NULL ELSE last_accuracy_m END
       WHERE id = $2 AND user_id = $3
       RETURNING *`,
      [enabled, req.params.id, req.user.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Application not found' });

    const io = req.app.get('io');
    io.to(`admin-room`).emit('location-sharing-changed', {
      applicationId: result.rows[0].id,
      enabled,
    });

    res.json({ application: result.rows[0] });
  } catch (err) {
    console.error('Toggle location sharing error:', err);
    res.status(500).json({ error: 'Something went wrong updating location sharing' });
  }
});

// POST /api/applications/:id/location  { lat, lng, accuracy }
// Candidate's device pushes a location update. Rejected if sharing isn't on
// or the applicant has already been marked picked up. accuracy is the
// device's reported GPS accuracy radius in meters (optional).
router.post('/:id/location', requireAuth, async (req, res) => {
  const { lat, lng, accuracy } = req.body || {};
  if (typeof lat !== 'number' || typeof lng !== 'number') {
    return res.status(400).json({ error: 'lat and lng (numbers) are required' });
  }
  const accuracyM = typeof accuracy === 'number' ? accuracy : null;

  try {
    const result = await pool.query(
      `UPDATE applications
       SET last_lat = $1, last_lng = $2, last_accuracy_m = $3, last_location_at = now()
       WHERE id = $4 AND user_id = $5
         AND location_sharing_enabled = true
         AND picked_up_at IS NULL
       RETURNING *`,
      [lat, lng, accuracyM, req.params.id, req.user.id]
    );

    if (!result.rows[0]) {
      return res.status(409).json({ error: 'Location sharing is not active for this application' });
    }

    const io = req.app.get('io');
    io.to('admin-room').emit('location-update', {
      applicationId: result.rows[0].id,
      lat,
      lng,
      accuracy: accuracyM,
      at: result.rows[0].last_location_at,
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('Location update error:', err);
    res.status(500).json({ error: 'Something went wrong updating your location' });
  }
});

// POST /api/applications/:id/document
// Candidate uploads a verification PDF. Only allowed once the admin has
// approved this application. Moves status to pending_verification and
// notifies admins.
router.post('/:id/document', requireAuth, (req, res) => {
  upload.single('document')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    try {
      const result = await pool.query(
        `UPDATE applications
         SET document_filename = $1, document_mime = $2, document_data = $3,
             document_uploaded_at = now(), status = 'pending_verification'
         WHERE id = $4 AND user_id = $5 AND status = 'approved'
         RETURNING id, job_id, status`,
        [req.file.originalname, req.file.mimetype, req.file.buffer, req.params.id, req.user.id]
      );

      if (!result.rows[0]) {
        return res.status(409).json({ error: 'This application is not ready for a document upload' });
      }

      const app = result.rows[0];
      const userResult = await pool.query('SELECT full_name FROM users WHERE id = $1', [req.user.id]);
      const jobResult = await pool.query('SELECT title FROM jobs WHERE id = $1', [app.job_id]);
      const name = userResult.rows[0]?.full_name || 'A candidate';
      const jobTitle = jobResult.rows[0]?.title || 'a job';

      const notif = await pool.query(
        `INSERT INTO notifications (type, application_id, message)
         VALUES ('document_uploaded', $1, $2) RETURNING *`,
        [app.id, `${name} uploaded a document for ${jobTitle}`]
      );

      const io = req.app.get('io');
      io.to('admin-room').emit('notification', notif.rows[0]);
      io.to('admin-room').emit('application-updated', { applicationId: app.id, status: app.status });

      res.json({ ok: true, status: app.status });
    } catch (dbErr) {
      console.error('Document upload error:', dbErr);
      res.status(500).json({ error: 'Something went wrong uploading your document' });
    }
  });
});

// POST /api/applications/:id/messages  { body }
// Candidate replies on their own application's message thread. Notifies admins.
router.post('/:id/messages', requireAuth, async (req, res) => {
  const { body } = req.body || {};
  if (!body || !body.trim()) return res.status(400).json({ error: 'body is required' });

  try {
    const appCheck = await pool.query(
      `SELECT a.id, a.job_id, u.full_name, j.title
       FROM applications a
       JOIN users u ON u.id = a.user_id
       JOIN jobs j ON j.id = a.job_id
       WHERE a.id = $1 AND a.user_id = $2`,
      [req.params.id, req.user.id]
    );
    if (!appCheck.rows[0]) return res.status(404).json({ error: 'Application not found' });
    const app = appCheck.rows[0];

    const msgResult = await pool.query(
      `INSERT INTO application_messages (application_id, sender_role, sender_name, body)
       VALUES ($1, 'candidate', $2, $3) RETURNING *`,
      [app.id, app.full_name, body.trim()]
    );

    const notif = await pool.query(
      `INSERT INTO notifications (type, application_id, message)
       VALUES ('candidate_message', $1, $2) RETURNING *`,
      [app.id, `${app.full_name} replied about ${app.title}`]
    );

    const io = req.app.get('io');
    io.to('admin-room').emit('notification', notif.rows[0]);
    io.to('admin-room').emit('new-message', { applicationId: app.id, message: msgResult.rows[0] });

    res.status(201).json({ message: msgResult.rows[0] });
  } catch (err) {
    console.error('Candidate reply error:', err);
    res.status(500).json({ error: 'Something went wrong sending your message' });
  }
});

module.exports = router;