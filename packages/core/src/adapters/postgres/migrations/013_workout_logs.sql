BEGIN;
CREATE TABLE IF NOT EXISTS workout_logs (
  log_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  date TEXT NOT NULL CHECK (date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  weight_training JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(weight_training) = 'array'),
  cardio JSONB NOT NULL DEFAULT '{"type":"","durationMinutes":null}'::jsonb CHECK (jsonb_typeof(cardio) = 'object'),
  target_area TEXT NOT NULL DEFAULT '' CHECK (length(target_area) <= 120),
  review TEXT NOT NULL DEFAULT '' CHECK (length(review) <= 500),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS workout_logs_user_date_idx ON workout_logs(user_id, date DESC, created_at DESC);
COMMIT;
