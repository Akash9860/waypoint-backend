const express = require('express');
const pool = require('../db/pool');

const router = express.Router();

// Haversine distance in miles
function distanceMiles(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 3958.8;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// GET /api/jobs?keyword=&city=&lat=&lng=&remoteOnly=
router.get('/', async (req, res) => {
  const { keyword, city, lat, lng, remoteOnly } = req.query;

  try {
    const clauses = [];
    const params = [];

    if (keyword) {
      params.push(`%${keyword.toLowerCase()}%`);
      clauses.push(`(LOWER(title) LIKE $${params.length} OR LOWER(company) LIKE $${params.length} OR LOWER(keywords) LIKE $${params.length})`);
    }
    if (city) {
      params.push(`%${city.toLowerCase()}%`);
      clauses.push(`LOWER(city) LIKE $${params.length}`);
    }
    if (remoteOnly === 'true') {
      clauses.push('is_remote = true');
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const result = await pool.query(
      `SELECT id, title, company, employment, is_remote, city, lat, lng, pay_range, created_at
       FROM jobs ${where} ORDER BY created_at DESC LIMIT 200`,
      params
    );

    let jobs = result.rows;

    // If the client sent coordinates, compute distance and sort nearest first
    const userLat = parseFloat(lat);
    const userLng = parseFloat(lng);
    if (!Number.isNaN(userLat) && !Number.isNaN(userLng)) {
      jobs = jobs
        .map((job) => ({
          ...job,
          distanceMiles: job.is_remote
            ? 0
            : job.lat != null && job.lng != null
            ? Math.round(distanceMiles(userLat, userLng, job.lat, job.lng))
            : null,
        }))
        .sort((a, b) => (a.distanceMiles ?? Infinity) - (b.distanceMiles ?? Infinity));
    }

    res.json({ jobs, count: jobs.length });
  } catch (err) {
    console.error('Job search error:', err);
    res.status(500).json({ error: 'Something went wrong searching jobs' });
  }
});

// GET /api/jobs/:id
router.get('/:id', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM jobs WHERE id = $1', [req.params.id]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Job not found' });
    res.json({ job: result.rows[0] });
  } catch (err) {
    console.error('Get job error:', err);
    res.status(500).json({ error: 'Something went wrong fetching the job' });
  }
});

module.exports = router;
