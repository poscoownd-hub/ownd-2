BEGIN;
CREATE TABLE IF NOT EXISTS school_reservations (
  reservation_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  school_id TEXT NOT NULL,
  school_name TEXT NOT NULL,
  school_address TEXT NOT NULL,
  facility_names JSONB NOT NULL,
  date DATE NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  purpose TEXT NOT NULL,
  user_name TEXT NOT NULL,
  user_phone TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CHECK (end_time > start_time)
);
CREATE INDEX IF NOT EXISTS school_reservations_user_created_idx ON school_reservations(user_id, created_at DESC);
COMMIT;
