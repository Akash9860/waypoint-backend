-- Waypoint schema (PostgreSQL)

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,           -- bcrypt hash, never plaintext
  full_name     TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'candidate' CHECK (role IN ('candidate', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS jobs (
  id           SERIAL PRIMARY KEY,
  title        TEXT NOT NULL,
  company      TEXT NOT NULL,
  employment   TEXT NOT NULL,            -- Remote / Hybrid / On-site
  is_remote    BOOLEAN NOT NULL DEFAULT false,
  city         TEXT,
  lat          DOUBLE PRECISION,
  lng          DOUBLE PRECISION,
  pay_range    TEXT,
  description  TEXT,
  keywords     TEXT,                     -- simple search field
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_jobs_location ON jobs (lat, lng);

CREATE TABLE IF NOT EXISTS applications (
  id                SERIAL PRIMARY KEY,
  job_id            INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status            TEXT NOT NULL DEFAULT 'submitted'
                      CHECK (status IN ('submitted', 'reviewing', 'interview', 'offer', 'picked_up', 'closed')),
  -- pickup / location-sharing consent lives per-application, not per-user,
  -- and the candidate controls it end-to-end
  location_sharing_enabled BOOLEAN NOT NULL DEFAULT false,
  last_lat          DOUBLE PRECISION,
  last_lng          DOUBLE PRECISION,
  last_location_at  TIMESTAMPTZ,
  picked_up_at      TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (job_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_applications_user ON applications (user_id);
CREATE INDEX IF NOT EXISTS idx_applications_job ON applications (job_id);

-- seed a couple of sample jobs matching the frontend demo data
INSERT INTO jobs (title, company, employment, is_remote, city, lat, lng, pay_range, keywords)
VALUES
  ('Senior Product Designer', 'Arden Health', 'Remote', true, NULL, 37.7749, -122.4194, '$118K–$145K', 'design product ui ux'),
  ('Backend Engineer, Payments', 'Northbridge Financial', 'Hybrid', false, 'Chicago, IL', 41.8781, -87.6298, '$132K–$160K', 'backend node payments engineering'),
  ('Registered Nurse — ICU', 'Cascade Regional Medical', 'On-site', false, 'Portland, OR', 45.5051, -122.6750, '$41–$54/hr', 'nurse healthcare icu'),
  ('Growth Marketing Manager', 'Lumen & Co.', 'Remote', true, NULL, 37.7749, -122.4194, '$95K–$120K', 'marketing growth'),
  ('HVAC Technician', 'Tri-State Mechanical', 'On-site', false, 'Austin, TX', 30.2672, -97.7431, '$28–$36/hr', 'hvac trades technician')
ON CONFLICT DO NOTHING;
